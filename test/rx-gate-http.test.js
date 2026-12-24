import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createTempStore } from './helpers/app.js';
import { serve, signIn, clinicEnv, call } from './helpers/audit-history.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

test('Rx end-to-end: env-on clinic-off blocks consultation and only admins mutate gate', async t => {
  for (const role of ['admin', 'veterinarian']) {
    const f = await createTempStore({ patients: [{ id: 'p1', name: 'Dog', species: 'dog', owner: { name: 'Owner' } }], visits: [{ id: 'v1', patientId: 'p1', intakeType: 'walk-in', status: 'checked-in', medications: [] }] });
    const provider = await startOidcProvider({ subject: 'oidc|user1' });
    let calls = 0;
    const app = createApp({ dataStore: f.store, env: { ...clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|user1', id: 'user1', role }] }), VET_RX_AGENT_ENABLED: 'true' }, allowLoopbackOIDCForTests: true,
      rxAgent: { consult: async () => { calls++; return { ok: true }; } } });
    const running = await serve(app);
    t.after(async () => { await running.close(); await provider.close(); await f.close(); });
    const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
    const request = (path, method = 'GET', body) => call(running.base, path, { method, headers, body });
    const status = await request('/api/admin/rx-recommendation');
    assert.equal(status.status, role === 'admin' ? 200 : 403);
    const disabled = await request('/api/admin/rx-recommendation', 'PUT', { enabled: false });
    assert.equal(disabled.status, role === 'admin' ? 200 : 403);
    const enabled = await request('/api/admin/rx-recommendation', 'PUT', { enabled: true });
    assert.equal(enabled.status, role === 'admin' ? 409 : 403);
    if (role === 'veterinarian') {
      const sessionId = JSON.parse((await request('/api/session', 'POST', {})).body).sessionId;
      assert.equal((await request('/api/visits/v1/rx-consultations', 'POST', { sessionId, question: 'Options?' })).status, 409);
      assert.equal(calls, 0);
    }
    const events = await f.store.listAuditEvents({ action: 'rx.enablement' });
    assert.ok(events.some(e => e.outcome === (role === 'admin' ? 'success' : 'denied')));
  }
});

test('Rx end-to-end: failed denial audit returns a clean error and server stays available', async t => {
  for (const role of ['veterinarian', 'admin']) {
    const f = await createTempStore();
    const provider = await startOidcProvider({ subject: 'oidc|denial-test' });
    const app = createApp({ dataStore: f.store,
      env: clinicEnv({ issuer: provider.issuer, members: [{ sub: 'oidc|denial-test', id: 'denial-test', role }] }),
      allowLoopbackOIDCForTests: true });
    const running = await serve(app);
    t.after(async () => { await running.close(); await provider.close(); await f.close(); });
    const headers = { ...await signIn(running.base, provider), 'Content-Type': 'application/json' };
    const append = f.store.appendAuditEvent.bind(f.store);
    f.store.appendAuditEvent = async event => {
      if (event.action === 'rx.enablement' && event.outcome === 'denied') throw new Error('private audit failure');
      return append(event);
    };
    const response = await call(running.base, '/api/admin/rx-recommendation', { method: 'PUT', headers, body: { enabled: true } });
    if (role === 'veterinarian') assert.equal(response.status, 403, 'HTTP role denial survives audit failure');
    else assert.ok([500, 503].includes(response.status), `unexpected status ${response.status}`);
    assert.doesNotMatch(response.body, /private audit failure/);
    // An unhandled rejection fails node:test; a fresh request also proves the listener remains usable.
    assert.equal((await call(running.base, '/livez')).status, 200);
    f.store.appendAuditEvent = append;
    assert.equal((await call(running.base, '/api/admin/rx-recommendation', { method: 'PUT', headers, body: { enabled: true } })).status, role === 'admin' ? 409 : 403);
  }
});
