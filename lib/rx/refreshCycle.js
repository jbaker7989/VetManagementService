import { evaluateGates, renderGateReport } from './catalogGates.js';

const CYCLE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const REQUIRED_CATALOG_CHECKS = ['test', 'eval', 'docker'];

async function repositoryReady(gh, repo) {
  try {
    const settings = JSON.parse(await gh(['api', `repos/${repo}`]));
    if (settings.allow_auto_merge !== true) return false;
    let protection;
    try { protection = JSON.parse(await gh(['api', `repos/${repo}/branches/main/protection`])); } catch { /* Try active rulesets below. */ }
    const contexts = new Set([
      ...(protection?.required_status_checks?.contexts ?? []),
      ...(protection?.required_status_checks?.checks ?? []).map((check) => check.context),
    ]);
    let requiresPr = Boolean(protection?.required_pull_request_reviews);
    if (requiresPr && REQUIRED_CATALOG_CHECKS.every((name) => contexts.has(name))) return true;
    // This endpoint includes only active rules that apply to main, including organization rules.
    const rules = JSON.parse(await gh(['api', `repos/${repo}/rules/branches/main`, '--paginate', '--slurp']));
    for (const rule of rules.flat()) {
      if (rule.type === 'pull_request') requiresPr = true;
      if (rule.type === 'required_status_checks') {
        for (const check of rule.parameters?.required_status_checks ?? []) contexts.add(check.context);
      }
    }
    return requiresPr && REQUIRED_CATALOG_CHECKS.every((name) => contexts.has(name));
  } catch { return false; }
}

export async function applyCatalogAutoMerge({ diff, pr, repo, gh, dryRun = false, minDrugs = 500, runUrl }) {
  if (dryRun) return { autoMerge: false, dryRun: true };
  if (!/^\d+$/.test(String(pr)) || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw Error('Valid PR number and repository are required');
  if (runUrl && !/^https:\/\/[\w./-]+$/.test(runUrl)) throw Error('Invalid artifact/run URL');
  const result = evaluateGates(diff, { minDrugs });
  const ready = result.pass && await repositoryReady(gh, repo);
  if (ready) {
    await gh(['pr', 'merge', String(pr), '--auto', '--merge',
      ...(runUrl ? ['--body', `Catalog diff artifact and safety gate audit: ${runUrl}`] : [])]);
    return { autoMerge: true };
  }
  // A rerun must revoke an earlier auto-merge request before recording the block.
  const current = JSON.parse(await gh(['pr', 'view', String(pr), '--json', 'autoMergeRequest']));
  if (current.autoMergeRequest) await gh(['pr', 'merge', String(pr), '--disable-auto']);
  await gh(['label', 'create', 'catalog-needs-review', '--color', 'B60205', '--description', 'Catalog refresh requires safety review', '--force']);
  await gh(['pr', 'edit', String(pr), '--add-label', 'catalog-needs-review']);
  const report = renderGateReport(result) + (result.pass ? '\nrepository not set up for auto-merge (#101)\n' : '');
  await gh(['pr', 'comment', String(pr), '--body', report]);
  return { autoMerge: false };
}

function easternDate(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw Error('Invalid refresh date');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

export function cycleFor(date, explicit) {
  if (explicit !== undefined && explicit !== '') {
    if (!CYCLE.test(explicit)) throw Error('Cycle must be YYYY-MM with a valid month');
    return explicit;
  }
  const { year, month, day } = easternDate(date);
  return ['01', '07'].includes(month) && Number(day) <= 8 ? `${year}-${month}` : null;
}

export function isCycleDone({ cycle, mainCatalogVersion, openPrBranches = [] }) {
  if (!CYCLE.test(cycle ?? '')) return false;
  return (CYCLE.test(mainCatalogVersion ?? '') && mainCatalogVersion >= cycle)
    || openPrBranches.includes(`catalog/refresh-${cycle}`);
}

export function isLastRetry(date) {
  const { month, day } = easternDate(date);
  return ['01', '07'].includes(month) && day === '08';
}

export function failureIssue({ cycle, source, error, runUrl, existing }) {
  cycleFor(new Date(), cycle);
  return {
    action: existing ? 'comment' : 'open',
    title: `FDA catalog refresh ${cycle} failed`,
    body: `Priority: P1\n\nCycle: ${cycle}\nSource / failing stage: ${source}\n\nError:\n\n${error}\n\nActions run: ${runUrl}\n`,
  };
}
