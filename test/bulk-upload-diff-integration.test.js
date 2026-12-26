// #88 INTEGRATION: confirm re-plans each bulk upload row against the real store, and the create-match check runs
// inside the store's write transaction (#34 baseVersion), so a patient created between preview and confirm, even
// after confirm's own re-plan read, ends as one patient (an update or a rejection), never a duplicate. Runs on
// SQLite always and on PostgreSQL 16 when VET_PG_TEST_URL is set. Without baseVersion.match, creates behave exactly
// as before (chat, MCP and approval creates are unchanged). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createStore } from "../lib/store.js";
import { CHANGED_SINCE_PREVIEW, commitIntake, planIntake } from "../lib/intake.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";

const staff = Object.freeze({ type: "staff", id: "staff-88", clinicId: "north", role: "veterinarian" });
const ctx = (requestId) => ({ source: "upload-confirm", sessionId: "s-88", actor: staff, requestId });
const quiet = { log: () => {} };
const rex = { name: "Rex", species: "dog", owner: { name: "Ann Synthetic" } };
const rexRow = { name: "Rex", species: "dog", "owner.name": "Ann Synthetic" };
const named = async (store, name) => (await store.listPatients()).filter((p) => p.name.toLowerCase() === name.toLowerCase());

// Each factory returns a store; store.peer() is a second store on the same data (on PostgreSQL its own authority and
// pool, as a second server process would have).
async function sqliteStore(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const peer = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, clinicLocation: TEST_CLINIC_LOCATION });
  t.after(() => peer.close?.());
  return Object.assign(temp.store, { peer: () => peer });
}

async function postgresStore(t) {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const fixture = await postgresFactory(t);
  const make = (authority) => createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"),
    authority, clinicLocation: TEST_CLINIC_LOCATION,
  });
  return Object.assign(make(fixture.authority), { peer: () => make(fixture.make()) });
}

// The real store, except that its first upsertPatient call first runs `race` through the real store: the race lands
// after commitIntake's re-plan read and before the row's own write transaction.
function racing(store, race) {
  let pending = race;
  return Object.assign(Object.create(store), {
    async upsertPatient(record, context) {
      if (pending) { const run = pending; pending = null; await run(store); }
      return store.upsertPatient(record, context);
    },
  });
}

function scenarios(label, makeStore) {
  test(`#88 integration (${label}): baseVersion.match refuses a matching create in the transaction; without it creates are unchanged`, async (t) => {
    const store = await makeStore(t);
    await store.upsertPatient(rex, ctx("seed"));
    await assert.rejects(
      store.upsertPatient({ ...rex, owner: { name: "ann synthetic" } }, { ...ctx("matched"), baseVersion: { collection: "patients", id: null, match: { name: "REX", ownerName: "Ann Synthetic" } } }),
      (error) => error.code === "PROPOSAL_CONFLICT" && error.status === 409 && !/Rex|Ann/i.test(error.message),
    );
    assert.equal((await named(store, "Rex")).length, 1, "the refused create saved nothing");
    assert.equal((await store.listAuditEvents({ limit: 100 })).filter((e) => e.requestId === "matched").length, 0);

    await store.upsertPatient(rex, ctx("plain")); // chat, MCP and approval creates carry no match: unchanged
    await store.upsertPatient(rex, { ...ctx("approval"), baseVersion: { collection: "patients", id: null } });
    assert.equal((await named(store, "Rex")).length, 3);

    await store.upsertPatient({ name: "Pip", species: "cat", owner: { name: "Ann Synthetic" } }, { ...ctx("other"), baseVersion: { collection: "patients", id: null, match: { name: "Pip", ownerName: "Ann Synthetic" } } });
    assert.equal((await named(store, "Pip")).length, 1, "a create with no matching patient saves");

    for (const match of [{ name: "" , ownerName: "Ann" }, { name: "Rex" }, { name: "Rex", ownerName: 7 }, "Rex"]) {
      await assert.rejects(store.upsertPatient(rex, { ...ctx(`bad-${JSON.stringify(match).length}`), baseVersion: { collection: "patients", id: null, match } }), /Invalid baseVersion/);
    }
    await assert.rejects(store.upsertPatient({ patientId: "p-0001", status: "checked-in" }, { ...ctx("visit"), baseVersion: { collection: "visits", id: null, match: { name: "Rex", ownerName: "Ann" } } }), /Invalid baseVersion/);
  });

  test(`#88 integration (${label}): a patient created between preview and confirm becomes an update, not a duplicate`, async (t) => {
    const store = await makeStore(t);
    const plan = await planIntake(store, [rexRow]);
    assert.equal(plan.items[0].action, "created");
    await store.upsertPatient(rex, ctx("meanwhile"));
    const summary = await commitIntake(store, plan, ctx("confirm-1"), quiet);
    assert.equal(summary.created, 0);
    assert.equal(summary.updated, 1);
    assert.equal((await named(store, "Rex")).length, 1);
  });

  test(`#88 integration (${label}): a create racing confirm's own re-plan is caught in the write transaction, never duplicated`, async (t) => {
    const store = await makeStore(t);
    const plan = await planIntake(store, [rexRow]);
    const summary = await commitIntake(racing(store, (real) => real.upsertPatient(rex, ctx("race"))), plan, ctx("confirm-2"), quiet);
    assert.equal(summary.created + summary.updated + summary.rejected.length, 1);
    assert.equal(summary.created, 0, "the stale create was not saved");
    assert.equal((await named(store, "Rex")).length, 1, "exactly one Rex");
  });

  test(`#88 integration (${label}): two confirms of the same new patient at once, from two stores, create it once`, async (t) => {
    const store = await makeStore(t);
    const peer = store.peer();
    await peer.listPatients(); // the peer is open on the same data
    const [first, second] = [await planIntake(store, [rexRow]), await planIntake(peer, [rexRow])];
    const summaries = await Promise.all([commitIntake(store, first, ctx("confirm-a"), quiet), commitIntake(peer, second, ctx("confirm-b"), quiet)]);
    assert.equal(summaries.reduce((n, s) => n + s.created, 0), 1, "exactly one confirm created the patient");
    assert.equal((await named(store, "Rex")).length, 1, "no duplicate");
  });

  test(`#88 integration (${label}): an update racing confirm is re-planned and rejected when its diff no longer matches`, async (t) => {
    const store = await makeStore(t);
    const seeded = await store.upsertPatient({ ...rex, weightKg: 20 }, ctx("seed"));
    const plan = await planIntake(store, [{ id: seeded.id, weightKg: "25" }]);
    const summary = await commitIntake(racing(store, (real) => real.upsertPatient({ id: seeded.id, weightKg: 22 }, ctx("race"))), plan, ctx("confirm-3"), { ...quiet, checkedRows: [1] });
    assert.deepEqual(summary.rejected, [{ row: 1, errors: [CHANGED_SINCE_PREVIEW] }]);
    assert.equal((await store.findPatient({ id: seeded.id })).weightKg, 22, "the racing edit stands; the stale row saved nothing");
  });
}

scenarios("SQLite", sqliteStore);
if (process.env.VET_PG_TEST_URL) scenarios("PostgreSQL", postgresStore);
else test("#88 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
