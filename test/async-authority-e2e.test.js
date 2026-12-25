import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import path from 'node:path';
import { createStore } from '../lib/store.js';
import { createApp } from '../server.js';
import { sqliteFactory } from './storage-contract/sqliteFactory.js';
import { serve, call } from './helpers/audit-history.js';

// Yield BEFORE every operation to model a network adapter rather than immediate SQLite completion.
function delayedAuthority(authority) {
  const wrap = work => async tx => work(Object.fromEntries(Object.keys(tx).map(key => [key, async (...args) => { await tick(); return await tx[key](...args); }])));
  return { ready: () => authority.ready(), close: () => authority.close(), probeWrite: () => authority.probeWrite(), acquireLock: (...args) => authority.acquireLock(...args),
    read: work => authority.read(wrap(work)), write: (work, hooks) => authority.write(wrap(work), hooks) };
}

test('DB-01 e2e: normal store mutation and HTTP read work through delayed promise-only operations; retry is idempotent', async t => {
  const f = await sqliteFactory(t);
  const store = createStore({ patientsPath: path.join(f.directory, 'patients.json'), visitsPath: path.join(f.directory, 'visits.json'), authority: delayedAuthority(f.authority) });
  const context = { requestId: 'async-retry' };
  const input = { name: 'Synthetic Pet', species: 'dog' };
  const first = await store.mutatePatient(input, context);
  const replay = await store.mutatePatient(input, context);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.record, first.record);
  assert.equal(replay.event.eventId, first.event.eventId);
  assert.equal((await store.listChanges()).length, 1);
  const app = await serve(createApp({ dataStore: store, env: {} }));
  t.after(() => app.close());
  const response = await call(app.base, '/api/patients', { headers: { Host: new URL(app.base).host, Origin: app.base, 'X-Requested-With': 'vet-agent' } });
  assert.equal(response.status, 200, response.body);
  assert.equal(JSON.parse(response.body)[0].name, 'Synthetic Pet');
});

test('DB-01 integration: a fenced-out lease owner cannot write through the converted async handle', async t => {
  const f = await sqliteFactory(t);
  const store = createStore({ patientsPath: path.join(f.directory, 'patients.json'), visitsPath: path.join(f.directory, 'visits.json'), authority: delayedAuthority(f.authority) });
  const lease = await store.leaseTransaction(async h => await h.acquire('run', 'fenced-run', 60000));
  await f.authority.write(async tx => { const row = await tx.getLease('run', 'fenced-run'); await tx.putLease({ ...row, expiresAt: 0 }); });
  assert.equal(await store.leaseTransaction(async h => await h.recover('run', 'fenced-run')), true);
  await assert.rejects(store.leaseTransaction(async h => {
    await h.check(lease);
    await h.append({ action: 'test.fenced', outcome: 'success' });
  }), error => error.code === 'LEASE_FENCED');
  await assert.rejects(store.mutatePatient({ name: 'Refused', species: 'cat' }, { requestId: 'stale-write', lease }), error => error.code === 'LEASE_FENCED');
  assert.deepEqual(await store.listPatients(), []);
  assert.deepEqual(await store.listAuditEvents(), []);
});
