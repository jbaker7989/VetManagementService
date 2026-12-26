// #234 integration: real PostgreSQL 16 (VET_PG_TEST_URL; a throwaway schema and NOLOGIN roles per test). A checked-out
// connection is lost between statements of a read or write, by the server's idle_in_transaction_session_timeout
// (SQLSTATE 25P03) and by an explicit pg_terminate_backend on a separate authorized fixture connection (57P01). The
// operation rejects with the sanitized STORAGE_UNAVAILABLE contract, nothing partial persists, the process keeps
// running, and the same authority serves the next transaction on a fresh connection with stable sequences.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPostgresAuthority } from '../lib/storage/postgresAuthority.js';
import { postgresFactory } from './storage-contract/postgresFactory.js';

const url = process.env.VET_PG_TEST_URL;
const sanitized = (error) => error?.name === 'StorageError' && error.code === 'STORAGE_UNAVAILABLE' && error.status === 503
  && error.message === 'Clinic storage unavailable';
const event = (id) => ({ eventId: `evt-234-${id}`, requestId: `req-234-${id}`, action: 'synthetic.test', at: '2026-12-26T00:00:00.000Z' });

// An authority on its own pool, connected as the fixture's app role, tagged with a unique application_name so the
// terminating fixture connection can find exactly its backend.
async function faultAuthority(t, { idleInTransactionMs } = {}) {
  const fixture = await postgresFactory(t);
  const schema = fixture.authority.schema;
  const appRole = `app_${schema.slice('vet_'.length)}`;
  const applicationName = `vet234_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const settings = [`-c role=${appRole}`, `-c search_path=${schema}`];
  if (idleInTransactionMs) settings.push(`-c idle_in_transaction_session_timeout=${idleInTransactionMs}`);
  const pool = new pg.Pool({ connectionString: url, options: settings.join(' '), application_name: applicationName, max: 2 });
  const idleErrors = [];
  pool.on('error', (error) => idleErrors.push(error)); // as lib/storage/select.js openPool does
  const destroyed = [];
  pool.on('release', (error) => { if (error) destroyed.push(error.code ?? 'broken'); });
  const authority = createPostgresAuthority({ pool, schema });
  t.after(() => authority.close());
  await authority.ready();
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  t.after(() => admin.end());
  const terminate = async () => (await admin.query(`SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
    WHERE application_name = $1 AND state = 'idle in transaction'`, [applicationName])).rows.map((row) => row.terminated);
  const persisted = async () => ({
    events: (await fixture.pool.query('SELECT event_id, sequence FROM audit_events ORDER BY sequence')).rows.map((row) => [row.event_id, Number(row.sequence)]),
    meta: (await fixture.pool.query("SELECT key, value FROM meta WHERE key LIKE 'synthetic-234-%' ORDER BY key")).rows.map((row) => [row.key, row.value]),
  });
  return { fixture, pool, authority, terminate, persisted, idleErrors, destroyed };
}

async function healthyFollowUp(f, id) {
  const before = (await f.persisted()).events;
  const written = await f.authority.write(async (tx) => {
    const inserted = await tx.insertEvent(event(id), 'fingerprint');
    await tx.setMeta(`synthetic-234-${id}`, 'committed');
    return inserted.sequence;
  });
  assert.equal(written, (before.at(-1)?.[1] ?? 0) + 1, 'a fresh connection allocates the next contiguous sequence');
  assert.equal(await f.authority.read(async (tx) => tx.getMeta(`synthetic-234-${id}`)), 'committed');
}

// A callback that signals when it is between statements and then waits on an explicit release barrier, so the test,
// not a timer, decides when the abandoned work resumes. `done` settles with the callback's later statement.
function pausedCallback(between, after) {
  let ready, release;
  const readyPromise = new Promise((resolve) => { ready = resolve; });
  const barrier = new Promise((resolve) => { release = resolve; });
  const state = { ready: readyPromise, release, done: null };
  state.work = async (tx) => {
    await between(tx);
    state.done = (async () => { ready(); await barrier; return after(tx); })();
    return state.done;
  };
  return state;
}
const outcome = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

if (url) {
  test('#234 integration: SQLSTATE 25P03 idle-in-transaction timeout during a write rejects sanitized, leaves no partial write, and the next write succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t, { idleInTransactionMs: 300 });
    await healthyFollowUp(f, 'before');
    let afterCommit = 0;
    const paused = pausedCallback(async (tx) => {
      await tx.now();
      await tx.insertEvent(event('lost'), 'fingerprint');
      await tx.setMeta('synthetic-234-lost', 'partial');
    }, (tx) => tx.setMeta('synthetic-234-lost-2', 'partial'));
    const operation = outcome(f.authority.write(paused.work, { afterCommit() { afterCommit++; } }));
    await paused.ready;
    // The barrier stays closed: the server's timeout alone must end the operation.
    const { error } = await operation;
    assert.ok(sanitized(error), `a lost write is rejected, not committed (got ${error?.code ?? 'success'})`);
    assert.equal(error.cause?.code, '25P03', 'the private cause records the server timeout');
    // While the abandoned callback is still paused, the same authority commits on a fresh connection.
    await healthyFollowUp(f, 'during');
    paused.release();
    await assert.rejects(paused.done, sanitized, 'the abandoned callback\'s later statement fails');
    assert.equal(afterCommit, 0);
    assert.deepEqual(await f.persisted(), { events: [['evt-234-before', 1], ['evt-234-during', 2]], meta: [['synthetic-234-before', 'committed'], ['synthetic-234-during', 'committed']] }, 'no partial state; sequences stay contiguous');
    await healthyFollowUp(f, 'after');
    assert.deepEqual(f.destroyed, ['25P03'], 'the lost client was released to the pool exactly once, as destroyed');
    assert.equal(f.idleErrors.length, 0, 'the error was handled by the checked-out lifecycle, not the idle pool listener');
  });

  test('#234 integration: SQLSTATE 25P03 during a read rejects sanitized and the next read succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t, { idleInTransactionMs: 300 });
    const paused = pausedCallback((tx) => tx.now(), (tx) => tx.getMeta('synthetic-234-none'));
    const operation = outcome(f.authority.read(paused.work));
    await paused.ready;
    const { error } = await operation;
    assert.ok(sanitized(error), `a lost read is rejected (got ${error?.code ?? 'success'})`);
    assert.equal(error.cause?.code, '25P03');
    await healthyFollowUp(f, 'after-read');
    paused.release();
    await assert.rejects(paused.done, sanitized);
    assert.deepEqual(f.destroyed, ['25P03']);
  });

  test('#234 integration: pg_terminate_backend between statements (57P01) rejects sanitized, leaves no partial write, and the next transaction succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t);
    const paused = pausedCallback(async (tx) => {
      await tx.insertEvent(event('terminated'), 'fingerprint');
      await tx.setMeta('synthetic-234-terminated', 'partial');
    }, (tx) => tx.setMeta('synthetic-234-terminated-2', 'partial'));
    const operation = outcome(f.authority.write(paused.work)); // its rejection is captured before the kill
    await paused.ready; // the callback is between statements; its backend is idle in transaction
    // A separate authorized fixture connection ends exactly this backend, from the test's own control flow.
    assert.deepEqual(await f.terminate(), [true], 'exactly the authority\'s idle-in-transaction backend was terminated');
    const { error } = await operation;
    assert.ok(sanitized(error), `a terminated write is rejected, not committed (got ${error?.code ?? 'success'})`);
    assert.equal(error.cause?.code, '57P01', 'the private cause records the termination');
    paused.release();
    await assert.rejects(paused.done, sanitized, 'the abandoned callback\'s later statement fails');
    assert.deepEqual(await f.persisted(), { events: [], meta: [] }, 'no partial state: the transaction rolled back');
    await healthyFollowUp(f, 'after-terminate');
    assert.deepEqual(f.destroyed, ['57P01'], 'the terminated client was destroyed exactly once');
    assert.equal(await f.authority.read(async (tx) => tx.getMeta('synthetic-234-after-terminate')), 'committed');
  });

  test('#234 integration: pg_terminate_backend during a read rejects sanitized; the process and pool keep serving', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t);
    const paused = pausedCallback((tx) => tx.now(), (tx) => tx.getMeta('x'));
    const operation = outcome(f.authority.read(paused.work));
    await paused.ready;
    assert.deepEqual(await f.terminate(), [true]);
    const { error } = await operation;
    assert.ok(sanitized(error), `a terminated read is rejected (got ${error?.code ?? 'success'})`);
    assert.equal(error.cause?.code, '57P01');
    paused.release();
    await assert.rejects(paused.done, sanitized);
    await healthyFollowUp(f, 'after-read-terminate');
    assert.deepEqual(f.destroyed, ['57P01']);
  });
} else {
  test('#234 integration skipped: set VET_PG_TEST_URL to a disposable PostgreSQL 16 database', { skip: true }, () => {});
}
