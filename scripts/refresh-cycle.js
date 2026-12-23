#!/usr/bin/env node
import { readFile, appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cycleFor, isCycleDone, isLastRetry, failureIssue, applyCatalogAutoMerge } from '../lib/rx/refreshCycle.js';
import { evaluateGates, renderGateReport } from '../lib/rx/catalogGates.js';

const exec = promisify(execFile);
const run = async (command, args, cwd) => (await exec(command, args, { cwd, maxBuffer: 8 * 1024 * 1024 })).stdout;

export async function refreshCycleCli(args = process.argv.slice(2), {
  cwd = process.cwd(), now = () => new Date(), gh = (args) => run('gh', args, cwd),
  git = (args) => run('git', args, cwd),
} = {}) {
  const [command, ...flags] = args;
  const options = {};
  const allowed = new Set(['cycle', 'date', 'dry-run', 'source', 'error', 'error-file', 'run-url', 'pr', 'repo', 'min-drugs']);
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i].slice(2);
    if (!flags[i].startsWith('--') || !allowed.has(key) || flags[i + 1] === undefined) throw Error('Expected supported --option value');
    options[key] = flags[i + 1];
  }
  const date = options.date ? new Date(options.date) : now();
  if (command === 'auto-merge') {
    if (options['dry-run'] === 'true') return { autoMerge: false, dryRun: true };
    const diff = JSON.parse(await readFile(path.join(cwd, 'agent-home/rx/catalog-diff.json'), 'utf8'));
    return applyCatalogAutoMerge({ diff, pr: options.pr, repo: options.repo, gh,
      runUrl: options['run-url'],
      minDrugs: options['min-drugs'] === undefined ? 500 : Number(options['min-drugs']) });
  }
  if (command === 'is-last-retry') return { lastRetry: isLastRetry(date) };
  const cycle = cycleFor(date, options.cycle);
  if (command === 'status') {
    if (!cycle) return { cycle: '', done: false, shouldRun: false };
    const manifest = JSON.parse(await readFile(path.join(cwd, 'agent-home/rx/catalog-manifest.json'), 'utf8'));
    const prs = JSON.parse(await gh(['pr', 'list', '--state', 'open', '--base', 'main', '--head', `catalog/refresh-${cycle}`, '--json', 'headRefName']));
    const done = isCycleDone({ cycle, mainCatalogVersion: manifest.catalogVersion, openPrBranches: prs.map((pr) => pr.headRefName) });
    return { cycle, done, shouldRun: options['dry-run'] === 'true' || !done };
  }
  if (!cycle) throw Error('Outside refresh window; supply --cycle YYYY-MM');
  if (command === 'stamp-cycle') {
    const file = path.join(cwd, 'agent-home/rx/catalog-manifest.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    // A refresh cycle is distinct from the latest available source publication date.
    manifest.catalogVersion = cycle;
    await writeFile(file, JSON.stringify(manifest, null, 1) + '\n');
    return { cycle };
  }
  if (command === 'failure-issue') {
    const error = options['error-file'] ? (await readFile(path.resolve(cwd, options['error-file']), 'utf8')).slice(-12000) : options.error;
    const payload = failureIssue({ cycle, source: options.source || 'workflow', error: error || 'See Actions run for diagnostics', runUrl: options['run-url'] || '' });
    const issues = JSON.parse(await gh(['issue', 'list', '--state', 'all', '--search', `in:title "${payload.title}"`, '--limit', '100', '--json', 'number,title']));
    const existing = issues.find((issue) => issue.title === payload.title);
    if (existing) await gh(['issue', 'comment', String(existing.number), '--body', payload.body]);
    else await gh(['issue', 'create', '--title', payload.title, '--label', 'P1', '--body', payload.body]);
    return { cycle, action: existing ? 'comment' : 'open' };
  }
  if (command === 'publish') {
    if (options['dry-run'] === 'true') return { cycle, published: false };
    const branch = `catalog/refresh-${cycle}`;
    const manifest = JSON.parse(await readFile(path.join(cwd, 'agent-home/rx/catalog-manifest.json'), 'utf8'));
    const asOf = Object.entries(manifest.sources).map(([name, source]) => `${name} ${source.asOf}`).join(', ');
    const title = `FDA catalog refresh ${cycle} (${asOf})`;
    const bodyFile = 'agent-home/rx/catalog-diff.md';
    const diffFile = path.join(cwd, 'agent-home/rx/catalog-diff.json');
    // Legacy fixture-only publishers lack a JSON diff; they still get a fail-closed report.
    let diff = {};
    try { diff = JSON.parse(await readFile(diffFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const gates = evaluateGates(diff, { minDrugs: options['min-drugs'] === undefined ? 500 : Number(options['min-drugs']) });
    diff.gates = gates.gates;
    await writeFile(diffFile, JSON.stringify(diff, null, 2) + '\n');
    let body = '';
    try { body = await readFile(path.join(cwd, bodyFile), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    body = body.split('\n<!-- catalog-gates -->')[0];
    const runUrl = options['run-url'];
    if (runUrl && !/^https:\/\/[\w./-]+$/.test(runUrl)) throw Error('Invalid artifact/run URL');
    await writeFile(path.join(cwd, bodyFile), `${body}\n<!-- catalog-gates -->\n${renderGateReport(gates)}\n${runUrl ? `[Catalog diff artifact and build logs](${runUrl})` : 'Catalog diff artifact: see the FDA catalog refresh Actions run.'}\n`);
    // Stage only catalog outputs and label files; never clinic memory or unrelated changes.
    await git(['checkout', '-B', branch]);
    await git(['add', '--', 'agent-home/rx']);
    await git(['-c', 'user.name=FDA catalog refresh', '-c', 'user.email=fda-catalog-refresh@users.noreply.github.com', 'commit', '--allow-empty', '-m', title]);
    // The workflow serializes publishers; retries replace only this dedicated cycle branch.
    await git(['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${branch}`]);
    const prs = JSON.parse(await gh(['pr', 'list', '--state', 'open', '--base', 'main', '--head', branch, '--json', 'number']));
    let pr = prs[0]?.number;
    if (pr) await gh(['pr', 'edit', String(pr), '--title', title, '--body-file', bodyFile]);
    else {
      const url = await gh(['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body-file', bodyFile]);
      pr = url.trim().match(/\/pull\/(\d+)$/)?.[1];
    }
    return { cycle, published: true, ...(pr ? { pr } : {}) };
  }
  throw Error(`Unknown refresh command: ${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  refreshCycleCli().then(async (result) => {
    console.log(JSON.stringify(result));
    if (process.env.GITHUB_OUTPUT) {
      const names = { shouldRun: 'should-run', lastRetry: 'last-retry' };
      await appendFile(process.env.GITHUB_OUTPUT, Object.entries(result).map(([key, value]) => `${names[key] || key}=${value}\n`).join(''));
    }
  }).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
