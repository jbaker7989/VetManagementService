import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.js';
import { AUTHORITY_FILE, createStore } from '../lib/store.js';
import * as history from '../lib/auditHistory.js';
import { createTempStore } from './helpers/app.js';
import { TOKENS, call, clinicEnv, machine, serve } from './helpers/audit-history.js';
const actor = { type: 'system', id: 'fixture', role: 'service', clinicId: null };
const initiator = { type: 'staff', id: 'vet-1', role: 'veterinarian', clinicId: null };
export const message = (conversationId, kind = 'request', content = 'Consultation request from the clinic agent.\nRequested by: veterinarian vet-1\nPatient id: p-1\nVisit id: v-1\nQuestion') => ({ conversationId, fromAgent: 'clinic', toAgent: 'rx-recommendation', initiator, kind, content });

test('unit: agent filters reject unknown/repeated values and invalid date spans', () => {
  assert.equal(typeof history.parseAgentQuery, 'function');
  assert.equal(history.parseAgentQuery({ patientId: 'p-1', agent: 'clinic', kind: 'validation' }).filters.patientId, 'p-1');
  for (const query of [{ patientId: '<script>' }, { agent: 'bogus' }, { kind: 'bogus' }, { from: '2026-02-30T00:00:00Z' }, { from: '2024-01-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }, { from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }, { kind: ['request', 'error'] }, { nope: '1' }, { limit: '1.0' }]) assert.throws(() => history.parseAgentQuery(query));
});

test('integration: index is atomic, tracks context/outcome and rebuilds missing table on ready', async (t) => {
  const temp = await createTempStore(); t.after(() => temp.close());
  await temp.store.appendAgentMessage(message('c-1'), { actor });
  await temp.store.appendAgentMessage(message('c-1', 'error', 'synthetic error'), { actor });
  let rows = await temp.store.listAgentConversations();
  assert.equal(rows.length, 1); assert.equal(rows[0].patientId, 'p-1'); assert.equal(rows[0].visitId, 'v-1'); assert.equal(rows[0].outcome, 'failure'); assert.equal(rows[0].lastSeq, 2);
  const file = path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE);
  const db = new DatabaseSync(file);
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON agent_conversations BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  await assert.rejects(temp.store.appendAgentMessage(message('c-rollback'), { actor }));
  assert.equal((await temp.store.listAgentMessages()).length, 2);
  db.exec('DROP TRIGGER fail_index'); await temp.store.close(); db.exec('DROP TABLE agent_conversations'); db.close();
  const reopened = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath }); t.after(() => reopened.close());
  rows = await reopened.listAgentConversations(); assert.equal(rows[0].outcome, 'failure'); assert.equal(rows[0].patientId, 'p-1');
});

test('e2e: protected filtered pages, disclosure audit and one durable alert for a broken row', async (t) => {
  const temp = await createTempStore(); t.after(() => temp.close());
  for (const id of ['c-1', 'c-2', 'c-3']) await temp.store.appendAgentMessage(message(id), { actor });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() })); t.after(() => running.close());
  const get = (route, token = TOKENS.auditRead) => call(running.base, route, { headers: machine(token) });
  assert.equal((await get('/api/audit/agent-conversations', TOKENS.read)).status, 403);
  assert.equal((await get('/api/audit/agent-messages', TOKENS.read)).status, 403);
  const first = await get('/api/audit/agent-conversations?limit=2'); assert.equal(first.status, 200);
  const page = JSON.parse(first.body); assert.equal(page.items.length, 2); assert.ok(page.page.nextCursor);
  const second = JSON.parse((await get('/api/audit/agent-conversations?limit=2&cursor=' + page.page.nextCursor)).body);
  assert.equal(second.items.length, 1); assert.equal(new Set([...page.items, ...second.items].map(r => r.conversationId)).size, 3);
  for (const filter of ['patientId=p-1', 'visitId=v-1', 'agent=rx-recommendation', 'kind=request', 'conversationId=c-1', 'from=2020-01-01T00%3A00%3A00Z', 'to=2099-01-01T00%3A00%3A00Z']) assert.equal((await get('/api/audit/agent-messages?' + filter)).status, 200);
  assert.equal(JSON.parse((await get('/api/audit/agent-messages?patientId=missing')).body).items.length, 0);
  for (const query of ['kind=nope', 'patientId=%3Cscript%3E', 'afterSeq=1.2', 'agent=clinic&agent=clinic', 'to=bad']) assert.equal((await get('/api/audit/agent-messages?' + query)).status, 400);
  const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
  db.exec("DROP TRIGGER agent_messages_no_update; UPDATE agent_messages SET content='tampered' WHERE seq=1"); db.close();
  for (let i = 0; i < 2; i++) { const reply = JSON.parse((await get('/api/audit/agent-messages')).body); assert.equal(reply.chain.ok, false); assert.equal(reply.chain.brokenAt, 1); }
  assert.equal((await temp.store.listAuditEvents({ action: 'agent_messages.chain_broken' })).length, 1);
  const reads = await temp.store.listAuditEvents({ action: 'agent_messages_read' });
  assert.ok(reads.some(e => e.metadata.filter?.includes('patientId')));
  assert.ok(!JSON.stringify(reads.map(e => e.metadata)).includes('p-1'));
});

test('integration: audit run context links legacy requests and validation retries retain first route', async (t) => {
  const temp = await createTempStore({ visits: [{ id: 'v-linked', patientId: 'p-linked' }] }); t.after(() => temp.close());
  const turn = await temp.store.appendAuditEvent({ action: 'rx_consultation', outcome: 'success', actor, target: { type: 'visit', id: 'v-linked' } });
  await temp.store.appendAuditEvent({ action: 'workflow.run_start', outcome: 'success', actor, requestId: 'run-linked', runId: 'run-linked', causationId: turn.eventId, target: { type: 'workflow_run', id: 'run-linked' } });
  await temp.store.appendAgentMessage({ ...message('c-linked', 'request', 'legacy request'), runId: 'run-linked' }, { actor });
  await temp.store.appendAgentMessage({ ...message('c-linked', 'validation', '{"errors":["synthetic"]}'), fromAgent: 'rx-recommendation', toAgent: 'clinic', runId: 'run-linked' }, { actor });
  let [row] = await temp.store.listAgentConversations();
  assert.equal(row.patientId, 'p-linked'); assert.equal(row.visitId, 'v-linked'); assert.equal(row.fromAgent, 'clinic'); assert.equal(row.outcome, 'pending');
  await temp.store.appendAgentMessage(message('c-linked', 'validation', '{"errors":[]}'), { actor });
  [row] = await temp.store.listAgentConversations(); assert.equal(row.outcome, 'success'); assert.equal(row.lastSeq, 3);
});

test('e2e: staff refusal, cursor binding, message pages and fail-closed alert persistence', async (t) => {
  const temp = await createTempStore(); t.after(() => temp.close());
  for (let i = 0; i < 5; i++) await temp.store.appendAgentMessage(message('c-many', i ? 'response' : 'request', i ? 'answer ' + i : undefined), { actor });
  await temp.store.appendAgentMessage(message('c-other'), { actor });
  const { startOidcProvider } = await import('./helpers/oidc-provider.js');
  const { signIn } = await import('./helpers/audit-history.js');
  const provider = await startOidcProvider({ subject: 'oidc|vet-1' }); t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true })); t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  for (const route of ['agent-conversations', 'agent-messages']) assert.equal((await call(running.base, '/api/audit/' + route, { headers })).status, 403);
  const get = route => call(running.base, route, { headers: machine(TOKENS.auditRead) });
  let after = 0; const collected = [];
  for (let i = 0; i < 3; i++) { const page = JSON.parse((await get('/api/audit/agent-messages?conversationId=c-many&limit=2&afterSeq=' + after)).body); collected.push(...page.items); after = page.page.nextAfterSeq; }
  assert.deepEqual(collected.map(r => r.seq), [1, 2, 3, 4, 5]);
  const first = JSON.parse((await get('/api/audit/agent-conversations?limit=1')).body);
  assert.equal((await get('/api/audit/agent-conversations?patientId=p-1&cursor=' + first.page.nextCursor)).status, 400);
  assert.equal((await get('/api/audit/agent-conversations?cursor=broken')).status, 400);
  const from = encodeURIComponent(collected[0].createdAt); const to = encodeURIComponent(collected.at(-1).createdAt);
  assert.equal(JSON.parse((await get(`/api/audit/agent-messages?conversationId=c-many&from=${from}&to=${to}`)).body).items.length, 5);
  const db = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE)); t.after(() => db.close());
  db.exec("DROP TRIGGER agent_messages_no_update; UPDATE agent_messages SET content='changed' WHERE seq=1; CREATE TRIGGER fail_alert BEFORE INSERT ON audit_events WHEN NEW.action='agent_messages.chain_broken' BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  assert.equal((await get('/api/audit/agent-conversations')).status, 503);
  db.exec('DROP TRIGGER fail_alert');
  const replies = await Promise.all([get('/api/audit/agent-conversations'), get('/api/audit/agent-messages')]);
  assert.ok(replies.every(r => r.status === 200));
  assert.equal((await temp.store.listAuditEvents({ action: 'agent_messages.chain_broken' })).length, 1);
});

test('unit: original request identifiers take precedence over a visit moved after consultation', async () => {
  const { conversationSummary } = await import('../lib/agentConversations.js');
  const row = conversationSummary({ ...message('c-original'), createdAt: '2026-01-01T00:00:00.000Z', seq: 1 }, { patientId: 'p-moved', visitId: 'v-1' });
  assert.equal(row.patientId, 'p-1');
});
