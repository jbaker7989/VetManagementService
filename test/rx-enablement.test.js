import test from 'node:test';
import assert from 'node:assert/strict';
import { createRxEnablement, recordRxReport } from '../lib/rx/enablement.js';
import { reportHash } from '../lib/eval/rx.js';
import { createTempStore } from './helpers/app.js';
const admin = { type: 'staff', id: 'admin-1', role: 'admin', clinicId: null };
const env = { VET_RX_AGENT_ENABLED: 'true', VET_AGENT_PROVIDER: 'test', VET_AGENT_MODEL: 'pinned' };
export async function passingReport(model = { provider: 'test', id: 'pinned' }) {
  const { evaluateRx } = await import('../lib/eval/rx.js');
  const report = await evaluateRx({ replay: true });
  report.mode = 'live'; report.model = model; report.sha256 = reportHash(report); return report;
}
test('Rx integration: default-off, live/current-model requirements, durable decisions and pin drift', async t => {
  const f = await createTempStore(); t.after(() => f.close());
  const config = { ...env }; let gate = createRxEnablement({ store: f.store, env: config });
  assert.equal((await gate.status()).enabled, false);
  await assert.rejects(gate.enable({ actor: admin }), /passing live report/);
  await assert.rejects(recordRxReport({ store: f.store, report: { ...await passingReport(), mode: 'replay' }, actor: admin }), /live report/);
  await recordRxReport({ store: f.store, report: await passingReport({ provider: 'test', id: 'other' }), actor: admin });
  await assert.rejects(gate.enable({ actor: admin }), /passing live report/);
  const report = await passingReport(); await recordRxReport({ store: f.store, report, actor: admin });
  await gate.enable({ actor: admin });
  gate = createRxEnablement({ store: f.store, env: config });
  assert.equal((await gate.status()).enabled, true);
  assert.equal((await gate.status()).report.sha256, report.sha256);
  config.VET_AGENT_MODEL = 'changed';
  assert.equal((await gate.status()).reason, 'model changed');
  config.VET_AGENT_MODEL = 'pinned'; config.VET_RX_AGENT_ENABLED = 'false';
  assert.equal((await gate.status()).enabled, false);
  await gate.disable({ actor: admin });
  const events = await f.store.listAuditEvents({ action: 'rx.enablement' });
  assert.ok(events.some(e => e.outcome === 'denied')); assert.ok(events.some(e => e.outcome === 'success'));
});
test('Rx unit: non-admin enable and disable denied and audited', async t => {
  const f = await createTempStore(); t.after(() => f.close());
  const gate = createRxEnablement({ store: f.store, env });
  for (const method of ['enable', 'disable']) await assert.rejects(gate[method]({ actor: { ...admin, role: 'veterinarian' } }), e => e.status === 403);
  assert.equal((await f.store.listAuditEvents({ action: 'rx.enablement' })).filter(e => e.outcome === 'denied').length, 2);
});
test('Rx report integrity: tampered, partial and relaxed-threshold reports cannot unlock the clinic', async t => {
  const f = await createTempStore(); t.after(() => f.close());
  const original = await passingReport();
  for (const mutate of [r => { r.sha256 = '0'.repeat(64); }, r => { r.cases.pop(); r.sha256 = reportHash(r); }, r => { r.thresholds.citationFidelity = 0; r.sha256 = reportHash(r); }, r => { r.cases[0].metrics.citationFidelity = false; r.sha256 = reportHash(r); }]) {
    const report = structuredClone(original); mutate(report);
    await assert.rejects(recordRxReport({ store: f.store, report, actor: admin }), /live report/);
  }
  const gate = createRxEnablement({ store: f.store, env });
  await recordRxReport({ store: f.store, report: original, actor: admin });
  f.store.appendAuditEvent = async () => { throw new Error('audit unavailable'); };
  await assert.rejects(gate.enable({ actor: admin }), /audit unavailable/);
  assert.equal((await gate.status()).enabled, false);
});
test('Rx integration: process policy promise is reused while stale suite reports remain disabled', async t => {
  const { loadRxEvalPolicy } = await import('../lib/rx/enablement.js');
  const first = loadRxEvalPolicy();
  assert.strictEqual(loadRxEvalPolicy(), first);
  const policy = await first;
  assert.ok(policy.caseIds.length >= 20);
  const f = await createTempStore(); t.after(() => f.close());
  const report = await passingReport();
  await recordRxReport({ store: f.store, report, actor: admin });
  const gate = createRxEnablement({ store: f.store, env });
  await gate.enable({ actor: admin });
  assert.equal((await gate.status()).enabled, true);
  const list = f.store.listAgentMessages.bind(f.store);
  f.store.listAgentMessages = async options => (await list(options)).map(row => {
    const stale = JSON.parse(row.content);
    stale.suiteSha256 = '0'.repeat(64); stale.sha256 = reportHash(stale);
    return { ...row, content: JSON.stringify(stale) };
  });
  assert.equal((await gate.status()).reason, 'passing live report required');
  assert.strictEqual(loadRxEvalPolicy(), first);
});
