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
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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

if (url) {
  test('#234 integration: SQLSTATE 25P03 idle-in-transaction timeout during a write rejects sanitized, leaves no partial write, and the next write succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t, { idleInTransactionMs: 300 });
    await healthyFollowUp(f, 'before');
    let afterCommit = 0;
    let callbackDone;
    const started = Date.now();
    const error = await f.authority.write(async (tx) => {
      await tx.now();
      await tx.insertEvent(event('lost'), 'fingerprint');
      await tx.setMeta('synthetic-234-lost', 'partial');
      callbackDone = (async () => {
        await pause(1500); // the server ends the idle-in-transaction session while the callback is between statements
        return tx.setMeta('synthetic-234-lost-2', 'partial');
      })();
      return callbackDone;
    }, { afterCommit() { afterCommit++; } }).then(() => assert.fail('a lost write must not be reported as committed'), (rejected) => rejected);
    const elapsed = Date.now() - started;
    assert.ok(sanitized(error), `sanitized storage-unavailable (got ${error?.code})`);
    assert.equal(error.cause?.code, '25P03', 'the private cause records the server timeout');
    assert.ok(elapsed < 1400, `rejected when the server ended the session, not when the callback resumed (${elapsed} ms)`);
    // While the abandoned callback is still paused, the same authority commits on a fresh connection.
    await healthyFollowUp(f, 'during');
    await assert.rejects(callbackDone, sanitized, 'the abandoned callback\'s later statement fails');
    assert.equal(afterCommit, 0);
    assert.deepEqual(await f.persisted(), { events: [['evt-234-before', 1], ['evt-234-during', 2]], meta: [['synthetic-234-before', 'committed'], ['synthetic-234-during', 'committed']] }, 'no partial state; sequences stay contiguous');
    await healthyFollowUp(f, 'after');
    assert.deepEqual(f.destroyed, ['25P03'], 'the lost client was released to the pool exactly once, as destroyed');
    assert.equal(f.idleErrors.length, 0, 'the error was handled by the checked-out lifecycle, not the idle pool listener');
  });

  test('#234 integration: SQLSTATE 25P03 during a read rejects sanitized and the next read succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t, { idleInTransactionMs: 300 });
    const error = await f.authority.read(async (tx) => { await tx.now(); await pause(1500); return tx.getMeta('synthetic-234-none'); })
      .then(() => assert.fail('a lost read must reject'), (rejected) => rejected);
    assert.ok(sanitized(error));
    assert.equal(error.cause?.code, '25P03');
    await healthyFollowUp(f, 'after-read');
  });

  test('#234 integration: pg_terminate_backend between statements (57P01) rejects sanitized, leaves no partial write, and the next transaction succeeds', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t);
    let terminated;
    const error = await f.authority.write(async (tx) => {
      await tx.insertEvent(event('terminated'), 'fingerprint');
      await tx.setMeta('synthetic-234-terminated', 'partial');
      terminated = await f.terminate(); // a separate authorized fixture connection ends exactly this backend
      await pause(200); // let the FATAL and the socket end arrive while no statement is active
      await tx.setMeta('synthetic-234-terminated-2', 'partial');
    }).then(() => assert.fail('a terminated write must not be reported as committed'), (rejected) => rejected);
    assert.deepEqual(terminated, [true], 'exactly the authority\'s idle-in-transaction backend was terminated');
    assert.ok(sanitized(error));
    assert.equal(error.cause?.code, '57P01', 'the private cause records the termination');
    assert.deepEqual(await f.persisted(), { events: [], meta: [] }, 'no partial state');
    await healthyFollowUp(f, 'after-terminate');
    assert.deepEqual(f.destroyed, ['57P01'], 'the terminated client was destroyed exactly once');
    const reads = await f.authority.read(async (tx) => {
      const value = await tx.getMeta('synthetic-234-after-terminate');
      return value;
    });
    assert.equal(reads, 'committed');
  });

  test('#234 integration: pg_terminate_backend during a read rejects sanitized; the process and pool keep serving', { timeout: 30000 }, async (t) => {
    const f = await faultAuthority(t);
    const error = await f.authority.read(async (tx) => { await tx.now(); await f.terminate(); await pause(200); return tx.getMeta('x'); })
      .then(() => assert.fail('must reject'), (rejected) => rejected);
    assert.ok(sanitized(error));
    assert.equal(error.cause?.code, '57P01');
    await healthyFollowUp(f, 'after-read-terminate');
  });
} else {
  test('#234 integration skipped: set VET_PG_TEST_URL to a disposable PostgreSQL 16 database', { skip: true }, () => {});
}
