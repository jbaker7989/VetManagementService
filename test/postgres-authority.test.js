import test from 'node:test';
import { readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import * as adapter from '../lib/storage/postgresAuthority.js';

const { createPostgresAuthority, retryTransaction } = adapter;
const postgresHealth = (...args) => adapter.postgresHealth(...args);
import { authorityContract } from './storage-contract/authority.test.js';
import { postgresFactory } from './storage-contract/postgresFactory.js';

for (const code of ['40001', '40P01']) test(`PostgreSQL unit: bounded retry of ${code}`, async () => {
  let calls = 0;
  assert.equal(await retryTransaction(async () => { if (++calls < 3) throw Object.assign(new Error('retry'), { code }); return 'ok'; }, 3, async () => {}), 'ok');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retryTransaction(async () => { calls++; throw Object.assign(new Error('retry'), { code }); }, 3, async () => {}));
  assert.equal(calls, 3);
});
test('PostgreSQL unit: ordinary failures are never retried', async () => {
  let calls = 0;
  await assert.rejects(retryTransaction(async () => { calls++; throw new Error('abort'); }, 3, async () => {}), /abort/);
  assert.equal(calls, 1);
});

// A pool double whose connections always fail with driver text that must never leak.
const failingPool = () => {
  const pool = { ended: 0, async connect() { throw Object.assign(new Error('connect ECONNREFUSED password=synthetic-secret host=db.internal'), { code: 'ECONNREFUSED' }); }, async query() { return pool.connect(); }, async end() { pool.ended++; } };
  return pool;
};
test('PostgreSQL unit: connection failures become generic storage errors without driver text', async () => {
  const authority = createPostgresAuthority({ pool: failingPool() });
  for (const call of [() => authority.ready(), () => authority.read(async () => {}), () => authority.write(async () => {}), () => authority.probeWrite()]) {
    await assert.rejects(call(), error => error.name === 'StorageError' && error.code === 'STORAGE_UNAVAILABLE' && !/secret|internal|ECONNREFUSED/.test(error.message));
  }
});
test('PostgreSQL unit: postgresHealth reports failure without connection details or error text', async () => {
  const health = await postgresHealth(createPostgresAuthority({ pool: failingPool() }));
  assert.deepEqual(health, { ok: false, migrationVersion: null });
  assert.deepEqual(await postgresHealth({}), { ok: false, migrationVersion: null }, 'a non-PostgreSQL authority is not healthy');
  const hanging = { connect: () => new Promise(() => {}), query: () => new Promise(() => {}), async end() {} };
  assert.deepEqual(await postgresHealth(createPostgresAuthority({ pool: hanging }), { timeoutMs: 20 }), { ok: false, migrationVersion: null }, 'a hung database times out');
});
test('PostgreSQL unit: close() drains the pool exactly once', async () => {
  const pool = failingPool();
  const authority = createPostgresAuthority({ pool });
  await authority.close(); await authority.close();
  assert.equal(pool.ended, 1);
});
if (process.env.VET_PG_TEST_URL) {
  authorityContract('PostgreSQL', postgresFactory);
  test('PostgreSQL integration: independent authorities serialize chain heads and committed event order', async t => {
    const fixture = await postgresFactory(t);
    const writers = Array.from({length: 4}, () => fixture.make());
    t.after(async () => { for (const writer of writers) await writer.close(); });
    const commits = [];
    await Promise.all(writers.map((writer,index) => writer.write(async tx => {
      const prior = await tx.lastAgentMessageHash();
      const previousEvent = (await tx.listEvents({order:'desc',throughSequence:1000,limit:1}))[0];
      const row = { messageId:`parallel-${index}`,conversationId:'parallel',fromAgent:'a',toAgent:'b',
        kind:'request',content:'synthetic',initiator:{type:'system'},createdAt:'2026-12-24',
        eventId:`parallel-event-${index}`,prevHash:prior ?? 'genesis',hash:`parallel-hash-${index}` };
      await tx.insertAgentMessage(row);
      const event = await tx.insertEvent({eventId:row.eventId,requestId:row.messageId,action:'parallel'},'same');
      assert(event.sequence > (previousEvent?.sequence ?? 0));
      return event.sequence;
    },{afterCommit() { commits.push(index); }})));
    const rows = await fixture.authority.read(async tx => await tx.listAgentMessages());
    assert.equal(rows.length,4);
    assert.equal(rows[0].prevHash,'genesis');
    for (let i=1;i<rows.length;i++) assert.equal(rows[i].prevHash,rows[i-1].hash);
    assert.equal(commits.length,4);
    const events = await fixture.authority.read(async tx => await tx.listEvents());
    assert.deepEqual(events.map(e => e.eventId), rows.map(r => r.eventId));
    assert.deepEqual(events.map(e => e.sequence), [1, 2, 3, 4], 'contended commits allocate contiguous sequences');
    assert.deepEqual(rows.map(r => r.seq), [1, 2, 3, 4]);
  });
  test('PostgreSQL integration: independent adapters replay one idempotent request under contention', async t => {
    const fixture = await postgresFactory(t);
    const writers = Array.from({length: 3},() => fixture.make());
    t.after(async () => { for (const writer of writers) await writer.close(); });
    const results = await Promise.all(writers.map(writer => writer.write(async tx => {
      const prior = await tx.getRequest('shared-request');
      if (prior) return prior.result;
      await new Promise(resolve => setTimeout(resolve,20));
      const event = await tx.insertEvent({eventId:'shared-event',requestId:'shared-request',action:'synthetic'},'same');
      const result = {sequence:event.sequence};
      await tx.putRequest({requestId:'shared-request',fingerprint:'same',result,eventId:event.eventId,createdAt:'2026-12-24'});
      return result;
    })));
    assert.deepEqual(results,Array(3).fill(results[0]));
    assert.equal((await fixture.authority.read(async tx => await tx.eventStats())).eventCount,1);
  });
  test('PostgreSQL integration: retries roll back whole callbacks and afterCommit never replays', async t => {
    const {authority} = await postgresFactory(t);
    for (const code of ['40001','40P01']) {
      let calls=0;
      await authority.write(async tx => {
        calls++;
        assert.equal(await tx.getMeta(code),null);
        await tx.setMeta(code,'committed');
      },{beforeCommit() { if (calls<3) throw Object.assign(new Error('synthetic retry'),{code}); }});
      assert.equal(calls,3);
    }
    let calls=0;
    await assert.rejects(authority.write(async tx => { calls++; await tx.setMeta('after-retry','durable'); },{
      afterCommit() { throw Object.assign(new Error('after commit'),{code:'40001'}); },
    }),/after commit/);
    assert.equal(calls,1);
    assert.equal(await authority.read(async tx => await tx.getMeta('after-retry')),'durable');
  });
  test('PostgreSQL integration: read snapshots are consistent and cannot write', async t => {
    const fixture = await postgresFactory(t);
    const other = fixture.make(); t.after(async () => await other.close());
    await fixture.authority.write(async tx => await tx.setMeta('snapshot','before'));
    await fixture.authority.read(async tx => {
      assert.equal(await tx.getMeta('snapshot'),'before');
      await other.write(async writer => await writer.setMeta('snapshot','after'));
      assert.equal(await tx.getMeta('snapshot'),'before');
    });
    await assert.rejects(fixture.authority.read(async tx => await tx.setMeta('forbidden','write')));
    assert.equal(await fixture.authority.read(async tx => await tx.getMeta('forbidden')),null);
  });
  test('PostgreSQL integration: postgresHealth reports the migration version and fails closed on drift', async t => {
    const fixture = await postgresFactory(t);
    // The newest shipped migration (#140 added 002); computed so later migrations need no edit here.
    const latest = Math.max(...(await readdir(new URL('../lib/storage/migrations/pg/', import.meta.url))).filter(n => /^\d{3}-.*\.sql$/.test(n)).map(n => Number.parseInt(n, 10)));
    assert.ok(latest >= 3, 'migrations 002 (#140) and 003 (#139) ship');
    assert.deepEqual(await postgresHealth(fixture.authority), { ok: true, migrationVersion: latest });
    await fixture.tamperChecksum();
    assert.deepEqual(await postgresHealth(fixture.make()), { ok: false, migrationVersion: null });
  });
  test('PostgreSQL integration: independent grants and triggers, clinic binding and checksum verification', async t => {
    const fixture = await postgresFactory(t);
    await fixture.verifySecurity();
    await fixture.authority.write(async tx => await tx.setMeta('clinic_id', 'synthetic-clinic'));
    await fixture.authority.write(async tx => await tx.setMeta('clinic_id', 'synthetic-clinic'));
    await assert.rejects(fixture.authority.write(async tx => await tx.setMeta('clinic_id', 'other')));
    assert.equal(await fixture.authority.read(async tx => await tx.getMeta('clinic_id')), 'synthetic-clinic');
    await fixture.verifyChecksums();
  });
  test('PostgreSQL end-to-end: normal store mutation and audited idempotent replay survive reopening', async t => {
    const fixture = await postgresFactory(t);
    const store = fixture.makeStore();
    await store.mutatePatient({ name: 'Synthetic', species: 'cat' }, { requestId: 'pg-e2e' });
    assert.equal((await store.listPatients()).length, 1);
    assert.equal((await store.listAuditEvents()).length, 1);
    await fixture.authority.close();
    const reopened = fixture.make();
    try {
      assert.equal((await reopened.read(async tx => await tx.listRecords('patients')))[0].name, 'Synthetic');
      assert.equal((await reopened.read(async tx => await tx.eventStats())).eventCount, 1);
    } finally { await reopened.close(); }
  });
} else test('PostgreSQL contract skipped: set VET_PG_TEST_URL to run against PostgreSQL 16', { skip: true }, () => {});
