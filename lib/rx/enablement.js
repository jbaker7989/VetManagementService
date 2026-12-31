import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { configuredModel } from '../agentModel.js';
import { rxAgentEnabled } from '../rxAgent.js';
import { agentKillSwitch } from '../agents/switches.js';
import { loadRxSuite, reportHash } from '../eval/rx.js';
import { summarizeRx } from '../eval/scorer.js';
import { stableStringify } from '../auditEvents.js';
import { currentRxBehavior as currentBehavior } from './behavior.js';
const conversationId = 'rx-eval-reports';
const same = (a, b) => Boolean(a && b && a.provider === b.provider && a.id === b.id);
const failure = (message, status = 409) => Object.assign(new Error(message), { status });
// A running process uses one deployed suite/threshold policy. Restart after deploying changes.
// Memoize the promise itself so concurrent requests share both the load and any failure.
let policyPromise;
export function loadRxEvalPolicy() {
  return policyPromise ??= Promise.all([
    loadRxSuite(),
    readFile(new URL('../../eval/rx/thresholds.json', import.meta.url), 'utf8').then(JSON.parse),
  ]).then(([suite, thresholds]) => ({
    thresholds,
    thresholdsJson: stableStringify(thresholds),
    suiteSha256: createHash('sha256').update(stableStringify(suite)).digest('hex'),
    caseIds: suite.map(c => c.id),
  }));
}
async function validReport(report) {
  try {
    const policy = await loadRxEvalPolicy();
    return report?.suite === 'rx' && report.mode === 'live' && typeof report.id === 'string' && Number.isFinite(Date.parse(report.date))
      && report.sha256 === reportHash(report) && report.model?.provider && report.model?.id
      && report.suiteSha256 === policy.suiteSha256
      && JSON.stringify(report.cases.map(c => c.id)) === JSON.stringify(policy.caseIds)
      && stableStringify(report.thresholds) === policy.thresholdsJson
      && summarizeRx(report.cases, policy.thresholds).passed && report.totals.passed;
  } catch { return false; }
}
// Trusted CLI-only surface, deliberately not exposed by the HTTP admin route.
export async function recordRxReport({ store, report, actor }) {
  if (!await validReport(report) || report.behaviorSha256 !== await currentBehavior()) throw failure('A complete passing live report is required');
  return store.appendAgentMessage({ conversationId, fromAgent: 'rx-recommendation', toAgent: 'ask-rx', kind: 'validation', content: JSON.stringify(report), initiator: actor }, { actor });
}
async function allPages(read, cursor) {
  const rows = []; let after = 0;
  for (;;) { const page = await read(after); rows.push(...page); if (page.length < 1000) return rows; after = page.at(-1)[cursor]; }
}
export function createRxEnablement({ store, env = process.env, now = () => new Date(), behaviorDigest = currentBehavior }) {
  const reports = async () => {
    const rows = await allPages(afterSeq => store.listAgentMessages({ conversationId, afterSeq, limit: 1000 }), 'seq');
    const valid = [];
    for (const row of rows) { try { const report = JSON.parse(row.content); if (await validReport(report)) valid.push({ row, report }); } catch {} }
    return valid;
  };
  async function status() {
    const model = configuredModel(env);
    const events = await allPages(afterSequence => store.listAuditEvents({ action: 'rx.enablement', afterSequence, limit: 1000 }), 'sequence');
    const event = events.filter(e => e.outcome === 'success').at(-1);
    const selected = event?.metadata.decision === 'approve' ? (await reports()).find(r => r.row.messageId === event.target?.id) : null;
    const report = selected ? { id: selected.report.id, date: selected.report.date, sha256: selected.report.sha256 } : null;
    let reason = !event || event.metadata.decision !== 'approve' ? 'clinic disabled' : !selected ? 'passing live report required' : !same(model, selected.report.model) ? 'model changed'
      : selected.report.behaviorSha256 !== await behaviorDigest() ? 'agent behavior changed' : null;
    if (!rxAgentEnabled(env)) reason = agentKillSwitch(env) ? 'kill switch' : 'deployment disabled';
    return { enabled: reason === null, reason, model, report };
  }
  async function decide(enabled, { actor } = {}) {
    const event = (outcome, target = { type: 'feature', id: 'rx-recommendation' }) => ({ action: 'rx.enablement', outcome, actor, target, metadata: { decision: enabled ? 'approve' : 'reject' } });
    if (actor?.type !== 'staff' || actor.role !== 'admin') {
      await store.appendAuditEvent(event('denied')); throw failure('Administrator role required', 403);
    }
    let selected;
    if (enabled) {
      const model = configuredModel(env);
      const behavior = await behaviorDigest();
      selected = (await reports()).filter(r => same(model, r.report.model) && r.report.behaviorSha256 === behavior && Date.parse(r.report.date) <= new Date(now()).getTime()).at(-1);
      if (!selected) { await store.appendAuditEvent(event('denied')); throw failure('A passing live report for the pinned model is required'); }
    }
    await store.appendAuditEvent(event('success', selected ? { type: 'agent_message', id: selected.row.messageId } : undefined));
    return status();
  }
  // #214 HA-10 (K2): one model's own evidence. Each configured model needs its own passing live Rx report for the current
  // behaviour; a report is never shared between models. The clinic switch (status/decide above) is unchanged.
  async function isEligible(model) {
    const behavior = await behaviorDigest();
    const at = new Date(now()).getTime();
    return (await reports()).some(r => same(model, r.report.model) && r.report.behaviorSha256 === behavior && Date.parse(r.report.date) <= at);
  }
  return { status, isEligible, enable: args => decide(true, args), disable: args => decide(false, args) };
}
