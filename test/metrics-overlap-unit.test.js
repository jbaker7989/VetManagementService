// #237 unit: overlapping scrapes share one in-flight query per durable source. A scrape that finds its source in
// flight waits on the same query within its own timeout; it is down only when that query fails or outlasts its own
// deadline. There is never more than one pending query per source, the inflight entry is cleared when the query
// settles, and clinic gauges still wait for a verified binding. Fake sources driven by barriers; no timing races:
// a "settles after the timeout" case releases the query only after the timed-out scrape has answered.
import test from "node:test";
import assert from "node:assert/strict";
import { collectOperationalGauges, renderExposition } from "../lib/metrics.js";

const barrier = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const up = (text, source) => sample(text, `vet_metrics_source_up{source="${source}"}`);
const render = async (scrape) => renderExposition(await scrape);

// A clinic authority whose aggregate reads answer at once and count how often they ran.
function countingAuthority() {
  const calls = { read: 0 };
  return {
    calls,
    read: async (work) => {
      calls.read += 1;
      return work({
        stateStats: async (_collection, { groupBy }) => (groupBy ? { total: 2, groups: { queued: 2 } } : { total: 3, oldest: null }),
        listSnapshots: async () => [],
      });
    },
  };
}

// One row of the decision table: is the source already in flight when this scrape starts, does the query settle before
// or after this scrape's timeout, and does it succeed or fail.
const ROWS = [
  { inFlight: false, settles: "before", outcome: "success", expectUp: 1 },
  { inFlight: false, settles: "before", outcome: "failure", expectUp: 0 },
  { inFlight: false, settles: "after", outcome: "success", expectUp: 0 },
  { inFlight: false, settles: "after", outcome: "failure", expectUp: 0 },
  { inFlight: true, settles: "before", outcome: "success", expectUp: 1 },
  { inFlight: true, settles: "before", outcome: "failure", expectUp: 0 },
  { inFlight: true, settles: "after", outcome: "success", expectUp: 0 },
  { inFlight: true, settles: "after", outcome: "failure", expectUp: 0 },
];

test("237 unit AC1/AC3: source state decision table (in flight or not, settles before or after this scrape's timeout, success or failure)", async () => {
  for (const row of ROWS) {
    const name = JSON.stringify(row);
    const inflight = new Map();
    const query = barrier();
    const authority = countingAuthority();
    let calls = 0;
    // clinic_binding is the first source measured, so it is in flight as soon as collectOperationalGauges returns.
    const binding = () => { calls += 1; return query.promise; };
    const settle = () => (row.outcome === "success" ? query.resolve() : query.reject(new Error("synthetic binding failure")));
    // An earlier scrape (long timeout) owns the query when the row says the source is already in flight.
    const owner = row.inFlight ? collectOperationalGauges({ authority, binding, inflight, timeoutMs: 30_000 }) : null;
    if (row.inFlight) assert.equal(inflight.has("clinic_binding"), true, `${name}: the earlier scrape's query is in flight`);
    const scrape = collectOperationalGauges({ authority, binding, inflight, timeoutMs: row.settles === "before" ? 30_000 : 50 });
    let text;
    if (row.settles === "before") { settle(); text = await render(scrape); } else { text = await render(scrape); settle(); }
    if (owner) await owner;
    assert.equal(calls, 1, `${name}: one query for the source`);
    assert.equal(up(text, "clinic_binding"), row.expectUp, `${name}: source_up`);
    assert.equal(sample(text, "vet_approval_queue_depth"), row.expectUp === 1 ? 3 : undefined, `${name}: clinic gauges only after a verified binding`);
    await new Promise(setImmediate);
    assert.equal(inflight.size, 0, `${name}: the settled query left the inflight map`);
  }
});

test("237 unit AC1: each scrape keeps its own deadline on a shared query", async () => {
  const inflight = new Map();
  const query = barrier();
  const authority = countingAuthority();
  let calls = 0;
  const binding = () => { calls += 1; return query.promise; };
  const impatient = collectOperationalGauges({ authority, binding, inflight, timeoutMs: 50 });
  const patient = collectOperationalGauges({ authority, binding, inflight, timeoutMs: 30_000 });
  const another = collectOperationalGauges({ authority, binding, inflight, timeoutMs: 30_000 });
  const early = await render(impatient);
  assert.equal(up(early, "clinic_binding"), 0, "the scrape whose timeout passed reports the source down for its own response");
  assert.equal(sample(early, "vet_approval_queue_depth"), undefined);
  assert.equal(inflight.has("clinic_binding"), true, "the shared query keeps running after one waiter timed out");
  query.resolve();
  for (const text of [await render(patient), await render(another)]) {
    assert.equal(up(text, "clinic_binding"), 1, "a waiter whose deadline had not passed gets the shared result");
    assert.equal(sample(text, "vet_approval_queue_depth"), 3);
    assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 2);
  }
  assert.equal(calls, 1);
});

test("237 unit AC1: waiters on a shared source all see the same unmodified value", async () => {
  const inflight = new Map();
  const value = Object.freeze({ available: true });
  let calls = 0;
  const query = barrier();
  // models is measured last; start the waiters together so they meet on the same pending query.
  const models = () => { calls += 1; return query.promise; };
  const scrapes = [1, 2, 3].map(() => collectOperationalGauges({ models, inflight, timeoutMs: 30_000 }));
  while (!inflight.has("models")) await new Promise(setImmediate);
  query.resolve(value);
  for (const scrape of scrapes) {
    const text = await render(scrape);
    assert.equal(up(text, "models"), 1);
    assert.equal(sample(text, "vet_model_available"), 1);
  }
  assert.equal(calls, 1);
  assert.deepEqual(value, { available: true });
});

test("237 unit AC2: overlapping scrapes never start a second query per source, and a timed-out query is not repeated while it is pending", async () => {
  const inflight = new Map();
  const binding = barrier();
  const calls = { binding: 0, catalog: 0, models: 0 };
  const authority = countingAuthority();
  const options = {
    authority, inflight, timeoutMs: 50,
    binding: () => { calls.binding += 1; return binding.promise; },
    catalog: () => { calls.catalog += 1; return new Promise(() => {}); },
    models: () => { calls.models += 1; return new Promise(() => {}); },
  };
  // Five scrapes in a row, each timing out on a stuck binding, catalog and model status.
  for (let i = 0; i < 5; i++) {
    const text = await render(collectOperationalGauges(options));
    for (const source of ["clinic_binding", "catalog", "models"]) assert.equal(up(text, source), 0, `scrape ${i}: ${source} is down`);
    assert.equal(sample(text, "vet_approval_queue_depth"), undefined, `scrape ${i}: no clinic gauge without a verified binding`);
  }
  assert.deepEqual(calls, { binding: 1, catalog: 1, models: 1 }, "one pending query per source, however many scrapes");
  assert.equal(authority.calls.read, 0, "no clinic read starts without a verified binding");
  assert.deepEqual([...inflight.keys()].sort(), ["catalog", "clinic_binding", "models"]);

  // Once the stuck binding settles, the next scrape verifies again with a fresh query and reads the clinic gauges.
  binding.resolve();
  await binding.promise;
  await new Promise(setImmediate);
  assert.equal(inflight.has("clinic_binding"), false);
  const after = await render(collectOperationalGauges({ ...options, binding: async () => { calls.binding += 1; } }));
  assert.equal(up(after, "clinic_binding"), 1);
  assert.equal(sample(after, "vet_approval_queue_depth"), 3);
  assert.equal(calls.binding, 2);
});

test("237 unit AC2: the inflight entry is cleared when the query settles, on success and on failure, and never clears a newer query", async () => {
  const authority = countingAuthority();
  for (const outcome of ["success", "failure"]) {
    const inflight = new Map();
    const query = barrier();
    const scrape = collectOperationalGauges({ authority, binding: () => query.promise, inflight, timeoutMs: 30_000 });
    assert.equal(inflight.has("clinic_binding"), true, `${outcome}: in flight while pending`);
    if (outcome === "success") query.resolve(); else query.reject(new Error("synthetic binding failure"));
    const text = await render(scrape);
    assert.equal(up(text, "clinic_binding"), outcome === "success" ? 1 : 0);
    await new Promise(setImmediate);
    assert.equal(inflight.has("clinic_binding"), false, `${outcome}: cleared once settled`);
  }

  // The map is cleared and a newer scrape starts its own query while the older one is still pending: the older
  // query settling must not remove the newer one.
  const inflight = new Map();
  const older = barrier();
  const newer = barrier();
  const first = collectOperationalGauges({ authority, binding: () => older.promise, inflight, timeoutMs: 30_000 });
  inflight.clear();
  const second = collectOperationalGauges({ authority, binding: () => newer.promise, inflight, timeoutMs: 30_000 });
  const newerQuery = inflight.get("clinic_binding");
  older.resolve();
  await first;
  await new Promise(setImmediate);
  assert.equal(inflight.get("clinic_binding"), newerQuery, "the newer pending query is still the source's single flight");
  newer.resolve();
  assert.equal(up(await render(second), "clinic_binding"), 1);
  await new Promise(setImmediate);
  assert.equal(inflight.size, 0);
});

test("237 unit AC2: a shared binding failure leaves out the clinic gauges for every waiting scrape", async () => {
  const inflight = new Map();
  const binding = barrier();
  const authority = countingAuthority();
  const options = { authority, inflight, timeoutMs: 30_000, binding: () => binding.promise, catalog: () => ({ ageDays: 3 }) };
  const scrapes = [collectOperationalGauges(options), collectOperationalGauges(options)];
  binding.reject(new Error("clinic mismatch"));
  for (const scrape of scrapes) {
    const text = await render(scrape);
    assert.equal(up(text, "clinic_binding"), 0);
    for (const family of ["vet_approval_queue_depth", "vet_agent_jobs", "vet_snapshot_age_seconds"]) {
      assert.doesNotMatch(text, new RegExp(`^${family}(\\{| )`, "m"), `${family} is missing, not zero`);
    }
    assert.equal(sample(text, "vet_rx_catalog_age_days"), 3, "the catalog age is still reported");
  }
  assert.equal(authority.calls.read, 0);

  // A shared healthy binding: both scrapes get the clinic gauges.
  const healthy = barrier();
  const both = [collectOperationalGauges({ ...options, binding: () => healthy.promise }), collectOperationalGauges({ ...options, binding: () => healthy.promise })];
  healthy.resolve();
  for (const scrape of both) {
    const text = await render(scrape);
    assert.equal(up(text, "clinic_binding"), 1);
    assert.equal(sample(text, "vet_approval_queue_depth"), 3);
    assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 2);
  }
});

// Round 21 validation V1: a shared query runs the closure of the scrape that started it. A scrape whose own binding
// failed must not wait on (and so report) clinic reads that another, verified scrape started: clinic binding remains
// required for each response, not only for the scrape that owns the query.
test("237 unit AC2 (validation V1): a scrape whose binding fails does not report a verified scrape's in-flight clinic reads", async () => {
  const inflight = new Map();
  const held = barrier();
  const calls = { read: 0 };
  const authority = {
    read: async (work) => {
      calls.read += 1;
      await held.promise;
      return work({
        stateStats: async (_collection, { groupBy }) => (groupBy ? { total: 2, groups: { queued: 2 } } : { total: 3, oldest: null }),
        listSnapshots: async () => [],
      });
    },
  };
  const verified = collectOperationalGauges({ authority, inflight, timeoutMs: 30_000, binding: async () => {} });
  while (!inflight.has("approvals")) await new Promise(setImmediate);
  const refused = collectOperationalGauges({ authority, inflight, timeoutMs: 30_000, binding: async () => { throw new Error("binding unverifiable"); } });
  await new Promise(setImmediate); // the refused scrape has answered its binding and reached the clinic sources
  held.resolve();
  const [ok, denied] = [await render(verified), await render(refused)];
  assert.equal(up(ok, "clinic_binding"), 1);
  assert.equal(sample(ok, "vet_approval_queue_depth"), 3, "the verified scrape reports its clinic gauges");
  assert.equal(up(denied, "clinic_binding"), 0);
  for (const source of ["approvals", "jobs", "snapshots"]) assert.equal(up(denied, source), 0, `refused scrape: ${source} down`);
  for (const family of ["vet_approval_queue_depth", "vet_approval_queue_oldest_age_seconds", "vet_agent_jobs", "vet_snapshot_age_seconds"]) {
    assert.doesNotMatch(denied, new RegExp(`^${family}(\\{| )`, "m"), `refused scrape: ${family} missing, not zero`);
  }
  assert.equal(calls.read, 3, "only the verified scrape read the clinic");
});
