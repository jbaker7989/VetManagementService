// #234 unit: the checked-out client's lifecycle, driven by a controlled client emitter (no database). A checked-out
// pg client emits 'error' when its backend goes away between statements (25P03 idle-in-transaction timeout, 57P01
// pg_terminate_backend). The authority must own that event from acquisition to release: reject the operation with the
// sanitized STORAGE_UNAVAILABLE contract, release the client exactly once (destroying it), remove its listener, never
// report a lost write as committed, and serve the next operation on a fresh client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPostgresAuthority } from '../lib/storage/postgresAuthority.js';

const SECRET = 'password=synthetic-secret host=db.internal';
const fatal = (code, text) => Object.assign(new Error(`${text} (${SECRET})`), { code, severity: 'FATAL' });
const TIMEOUT = () => fatal('25P03', 'terminating connection due to idle-in-transaction timeout');
const TERMINATED = () => fatal('57P01', 'terminating connection due to administrator command');

// A controlled pg-like client. Queries succeed (schema_migrations returns the shipped checksums) until the connection
// is lost; then, like pg, every later query rejects with "not queryable".
class FakeClient extends EventEmitter {
  constructor(pool, id) { super(); this.pool = pool; this.id = id; this.sql = []; this.releases = []; this.queryable = true; }
  async query(sql) {
    this.sql.push(sql);
    if (!this.queryable) throw new Error('Client has encountered a connection error and is not queryable');
    if (this.pool.onQuery) await this.pool.onQuery(this, sql);
    if (!this.queryable) throw new Error('Client has encountered a connection error and is not queryable');
    if (/FROM schema_migrations/.test(sql)) return { rows: this.pool.migrations };
    if (/AS now/.test(sql)) return { rows: [{ now: new Date('2026-12-26T00:00:00Z') }] };
    return { rows: [], rowCount: 0 };
  }
  // pg: a backend FATAL with no active query is emitted on the client, then the socket's end is emitted again.
  lose(error) { this.queryable = false; this.emit('error', error); this.emit('error', new Error('Connection terminated unexpectedly')); }
  release(error) {
    this.releases.push(error);
    if (this.releases.length > 1) throw new Error('Release called on client which has already been released to the pool.');
  }
}

async function fakePool() {
  const { createHash } = await import('node:crypto');
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../lib/storage/migrations/pg/', import.meta.url);
  const migrations = [];
  for (const version of (await readdir(dir)).filter((name) => /^\d{3}-[a-z0-9-]+\.sql$/.test(name)).sort()) {
    migrations.push({ version, checksum: createHash('sha256').update(await readFile(new URL(version, dir), 'utf8')).digest('hex') });
  }
  const pool = { clients: [], migrations, onQuery: null, ended: 0,
    async connect() { const client = new FakeClient(pool, pool.clients.length + 1); pool.clients.push(client); return client; },
    async end() { pool.ended++; } };
  return pool;
}

const sanitizedUnavailable = (error) => error?.name === 'StorageError' && error.code === 'STORAGE_UNAVAILABLE' && error.status === 503
  && !/synthetic-secret|db\.internal|25P03|57P01|idle-in-transaction|administrator|not queryable/.test(error.message);

for (const [label, fault] of [['25P03 idle-in-transaction timeout', TIMEOUT], ['57P01 terminated backend', TERMINATED]]) {
  for (const mode of ['write', 'read']) {
    test(`#234 unit (${mode}, ${label}): a client error between statements rejects, removes the listener and releases once`, async () => {
      const pool = await fakePool();
      const authority = createPostgresAuthority({ pool });
      await authority.ready();
      const committed = [];
      let txClient;
      let later;
      const operation = authority[mode](async (tx) => {
        await tx.now();
        txClient = pool.clients.at(-1);
        assert.ok(txClient.listenerCount('error') >= 1, 'the authority listens while the client is checked out');
        txClient.lose(fault()); // between statements: no query is active, so pg emits on the client
        later = tx.getMeta('synthetic'); // the callback carries on: its next statement must fail, and never be left unhandled
        await later;
        return 'unreachable';
      }, mode === 'write' ? { afterCommit() { committed.push('afterCommit'); } } : undefined);
      await assert.rejects(operation, sanitizedUnavailable);
      await assert.rejects(later, 'the callback\'s later statement rejects (and was awaited by the authority)');
      assert.equal(txClient.releases.length, 1, 'released exactly once');
      assert.ok(txClient.releases[0], 'released with an error, so the pool destroys the broken client');
      assert.equal(txClient.listenerCount('error'), 0, 'the error listener is removed');
      assert.deepEqual(committed, [], 'a lost write never runs afterCommit');
      assert.ok(!txClient.sql.includes('COMMIT'), 'a lost transaction never sends COMMIT');
      // The next operation uses a fresh client and succeeds.
      assert.equal(await authority[mode](async (tx) => { await tx.now(); return 'healthy'; }), 'healthy');
      const fresh = pool.clients.at(-1);
      assert.notEqual(fresh, txClient);
      assert.deepEqual(fresh.releases, [undefined], 'the healthy client is returned to the pool normally');
      assert.equal(fresh.listenerCount('error'), 0);
    });
  }
}

test('#234 unit: a callback that swallows the lost connection still fails, and is not retried', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  await authority.ready();
  let calls = 0;
  await assert.rejects(authority.write(async (tx) => {
    calls++;
    pool.clients.at(-1).lose(TIMEOUT());
    try { await tx.getMeta('synthetic'); } catch { /* swallowed */ }
    return 'claims success';
  }), sanitizedUnavailable);
  assert.equal(calls, 1, 'connection loss is not a retryable transaction error');
  const lost = pool.clients.at(-1);
  assert.equal(lost.releases.length, 1);
  assert.ok(!lost.sql.includes('COMMIT'), 'never committed');
});

test('#234 unit: loss while the callback awaits non-database work rejects once the callback settles', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  await authority.ready();
  await assert.rejects(authority.write(async (tx) => {
    await tx.now();
    pool.clients.at(-1).lose(TERMINATED());
    await new Promise((resolve) => setTimeout(resolve, 5)); // e.g. awaiting a local computation; no statement follows
    return 'claims success';
  }), sanitizedUnavailable);
  const lost = pool.clients.at(-1);
  assert.equal(lost.releases.length, 1);
  assert.equal(lost.listenerCount('error'), 0);
});

test('#234 unit: loss during COMMIT is ambiguous: rejected, never replayed, afterCommit not run', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  await authority.ready();
  let calls = 0;
  const committed = [];
  pool.onQuery = async (client, sql) => { if (sql === 'COMMIT') client.lose(TERMINATED()); };
  await assert.rejects(authority.write(async (tx) => { calls++; await tx.now(); }, { afterCommit() { committed.push(1); } }), sanitizedUnavailable);
  assert.equal(calls, 1, 'an ambiguous commit is never replayed');
  assert.deepEqual(committed, []);
  assert.equal(pool.clients.at(-1).releases.length, 1);
});

test('#234 unit: an error emitted after an acknowledged COMMIT keeps the commit and destroys the client once', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  await authority.ready();
  const committed = [];
  let client;
  const result = await authority.write(async (tx) => { await tx.now(); client = pool.clients.at(-1); return 'saved'; }, {
    afterCommit() { client.lose(TERMINATED()); committed.push(1); },
  });
  assert.equal(result, 'saved', 'the acknowledged commit is reported as committed');
  assert.deepEqual(committed, [1]);
  assert.equal(client.releases.length, 1);
  assert.ok(client.releases[0], 'the broken client is destroyed, not returned to the pool');
  assert.equal(client.listenerCount('error'), 0);
});

test('#234 unit: serialization failures still retry on a fresh client, and every client is released once', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  await authority.ready();
  let calls = 0;
  assert.equal(await authority.write(async (tx) => {
    calls++;
    await tx.now();
    if (calls < 3) throw Object.assign(new Error('could not serialize access'), { code: '40001' });
    return 'ok';
  }), 'ok');
  assert.equal(calls, 3);
  for (const client of pool.clients) { assert.equal(client.releases.length, 1); assert.equal(client.listenerCount('error'), 0); }
});

test('#234 unit: a lost health-check client and a lost search_path setup are destroyed once without crashing', async () => {
  const pool = await fakePool();
  const authority = createPostgresAuthority({ pool });
  pool.onQuery = async (client, sql) => { if (/^SET search_path/.test(sql)) { pool.onQuery = null; client.lose(TIMEOUT()); } };
  await assert.rejects(authority.ready(), sanitizedUnavailable);
  assert.equal(pool.clients[0].releases.length, 1);
  assert.ok(pool.clients[0].releases[0]);
  assert.equal(pool.clients[0].listenerCount('error'), 0);
  await authority.ready(); // a fresh client verifies
  assert.equal(pool.clients.at(-1).listenerCount('error'), 0);
});

test('#234 unit: an unaffected request on another authority is not disturbed', async () => {
  const pool = await fakePool();
  const [lostAuthority, healthyAuthority] = [createPostgresAuthority({ pool }), createPostgresAuthority({ pool })];
  await lostAuthority.ready(); await healthyAuthority.ready();
  let resume;
  const paused = new Promise((resolve) => { resume = resolve; });
  const healthy = healthyAuthority.write(async (tx) => { await paused; await tx.now(); return 'healthy'; });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(lostAuthority.write(async (tx) => { pool.clients.at(-1).lose(TIMEOUT()); await tx.getMeta('synthetic'); }), sanitizedUnavailable);
  resume();
  assert.equal(await healthy, 'healthy');
});

// Coordinator follow-up: a lost transaction must not hold the serialized authority queue behind a paused callback.
for (const stage of ['callback', 'beforeCommit']) {
  test(`#234 unit: loss while the ${stage} is paused indefinitely rejects promptly, and a fresh transaction runs before the barrier opens`, async () => {
    const pool = await fakePool();
    const authority = createPostgresAuthority({ pool });
    await authority.ready();
    let open;
    const barrier = new Promise((resolve) => { open = resolve; });
    let calls = 0;
    let lostTx;
    const late = {};
    let reachedBarrier;
    const atBarrier = new Promise((resolve) => { reachedBarrier = resolve; });
    const committed = [];
    const paused = async () => {
      reachedBarrier();
      await barrier;
      // The abandoned work carries on: its statements, its handle and new authority calls all fail, without replay.
      late.statement = await lostTx.getMeta('synthetic').then(() => 'ran', (error) => error);
      late.nested = await authority.write(async () => 'nested').then(() => 'ran', (error) => error);
      return 'late result';
    };
    const operation = authority.write(async (tx) => {
      calls++;
      lostTx = tx;
      await tx.now();
      if (stage === 'callback') return paused();
      return 'callback done';
    }, { ...(stage === 'beforeCommit' ? { beforeCommit: paused } : {}), afterCommit() { committed.push(1); } });
    await atBarrier;
    const lostClient = pool.clients.at(-1);
    lostClient.lose(TERMINATED());
    await assert.rejects(operation, sanitizedUnavailable, 'rejects without waiting for the barrier');
    assert.equal(lostClient.releases.length, 1, 'released (destroyed) once, before the barrier opens');
    assert.ok(lostClient.releases[0]);
    assert.equal(lostClient.listenerCount('error'), 0);
    await assert.rejects(lostTx.getMeta('synthetic'), sanitizedUnavailable, 'the lost handle is invalidated at once');
    // The queue is free: a fresh transaction commits while the abandoned callback is still paused.
    assert.equal(await authority.write(async (tx) => { await tx.setMeta('k', 'v'); return 'fresh'; }), 'fresh');
    const fresh = pool.clients.at(-1);
    assert.notEqual(fresh, lostClient);
    assert.ok(fresh.sql.includes('COMMIT'));
    open();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(sanitizedUnavailable(late.statement), 'a late statement fails');
    assert.ok(sanitizedUnavailable(late.nested), 'the abandoned work cannot start new authority operations');
    assert.equal(calls, 1, 'never replayed');
    assert.deepEqual(committed, [], 'never reported as committed');
    assert.ok(!lostClient.sql.includes('COMMIT'), 'the lost transaction never sent COMMIT');
    assert.equal(lostClient.releases.length, 1, 'the late settlement does not release again');
    assert.equal(await authority.read(async (tx) => { await tx.now(); return 'still healthy'; }), 'still healthy');
  });
}
