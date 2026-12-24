// Round 5 re-test 4 of #52 (Claude tester): the d5821e2 preflight/save matrix, driven through the clinic
// agent's upsert_visit tool and the MCP integration proposal route as well as the store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createTempStore } from './helpers/app.js';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createSessionRegistry } from '../lib/sessionRegistry.js';
import { createVetTools } from '../lib/tools.js';

const extra = {
  name: 'Synthetic extra-label drug', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: '',
  extraLabel: true, extraLabelJustification: 'Synthetic justification for a different indication.',
  extraLabelDeparture: ['indication'],
};
const token = 'a1'.repeat(20);
const machineClients = JSON.stringify([{ id: 'mcp', sha256: createHash('sha256').update(token).digest('hex'), permissions: ['propose'] }]);
async function waitFor(fn) {
  for (let n = 0; n < 300; n++) { const value = await fn(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('Timed out');
}

async function caseFixture(t, start) {
  const temp = await createTempStore({
    patients: [{ id: 'dog', name: 'Dog', species: 'dog', owner: { name: 'Dog owner' } },
      { id: 'cat', name: 'Cat', species: 'cat', owner: { name: 'Cat owner' } },
      { id: 'cow', name: 'Cow', species: 'cattle', owner: { name: 'Cow owner' } }],
    visits: [{ id: 'visit', patientId: start, status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const sessions = createSessionRegistry({ idleMs: 60000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions, env: { HOST: '127.0.0.1', VET_API_CLIENTS: machineClients } })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await temp.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (route, body, headers) => fetch(url + route, { method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const machine = (route, body) => send(route, body, { Authorization: `Bearer ${token}` });
  const browser = (route, body) => send(route, body, { Origin: url, 'X-Requested-With': 'vet-agent' });
  const sessionId = (await (await browser('/api/session', {})).json()).sessionId;
  return { ...temp, machine, browser, sessionId };
}

test('re-test 4 #52 e2e: tool, MCP and the approved save agree for every move/stay, food/companion and withdrawal case', async (t) => {
  let cases = 0;
  for (const move of ['stay', 'move-only', 'move-with-new-entry']) {
    for (const destination of ['cow', 'cat']) {
      for (const withWithdrawal of [true, false]) {
        const label = `${move} to ${destination}, withdrawal ${withWithdrawal}`;
        const entry = withWithdrawal ? { ...extra, withdrawalTime: 'Meat 28 days' } : extra;
        const start = move === 'stay' ? destination : 'dog';
        const f = await caseFixture(t, start);
        if (move === 'move-only') await f.store.upsertVisit({ id: 'visit', medications: [entry] });
        const fields = move === 'stay' ? { id: 'visit', medications: [entry] }
          : move === 'move-only' ? { id: 'visit', patientId: destination }
          : { id: 'visit', patientId: destination, medications: [entry] };
        const expectedOk = destination === 'cat' || withWithdrawal;
        const before = await f.store.listVisits();

        // Clinic agent tool: queued only when the save can succeed; otherwise refused with the reason.
        const proposals = [];
        const tool = createVetTools(f.store, async (name, params) => { proposals.push(params); return { approved: false }; }, 'chat')
          .find((x) => x.name === 'upsert_visit');
        const toolResult = await tool.execute(`retest4-${cases}`, fields);
        assert.equal(proposals.length, expectedOk ? 1 : 0, `tool, ${label}`);
        if (!expectedOk) assert.match(toolResult.content[0].text, /withdrawalTime/, `tool, ${label}`);

        // MCP proposal: 202 and approvable to a real save when valid, 400 and never queued otherwise.
        const response = await f.machine('/api/integrations/proposals', { tool: 'upsert_visit', params: fields });
        assert.equal(response.status, expectedOk ? 202 : 400, `mcp, ${label}`);
        if (!expectedOk) {
          assert.match((await response.json()).error, /withdrawalTime/, `mcp, ${label}`);
          assert.deepEqual(await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json(), [], `mcp queue, ${label}`);
          assert.deepEqual(await f.store.listVisits(), before, `nothing saved, ${label}`);
        } else {
          const { id } = await response.json();
          await waitFor(async () => (await (await f.browser(`/api/actions?sessionId=${f.sessionId}`)).json()).find((a) => a.id === id));
          assert.equal((await f.browser(`/api/actions/${id}/approve`, { sessionId: f.sessionId })).status, 200, `approve, ${label}`);
          const outcome = await waitFor(async () => { const r = await (await f.machine(`/api/integrations/proposals/${id}`)).json(); return r.status !== 'pending' && r; });
          assert.equal(outcome.status, 'approved', `approved save, ${label}`);
          assert.equal((await f.store.listVisits())[0].patientId, destination, `saved patient, ${label}`);
        }
        cases += 1;
      }
    }
  }
  assert.equal(cases, 12);
});
