// #208 follow-up (consistency with #88): a clinic-scoped MCP bulk_intake under `upload` must not change an existing
// patient's weightKg (it drives Rx dosing) or the owner's phone, email or address without staff approval. Such a row is
// skipped as "needs a staff proposal". New patients are unaffected, and re-sending an unchanged value is not a change.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createStore } from "../lib/store.js";
import { commitIntake, parseUpload, planIntake } from "../lib/intake.js";
import * as proposals from "../lib/integrationProposals.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";

const HELD = "Needs a staff proposal for sensitive fields";
const OWNER = { name: "Owner One", phone: "555-0100", email: "one@example.test", address: "1 Synthetic Lane" };
const SEED = { name: "Rex", species: "dog", weightKg: 10, owner: OWNER };

// --- Unit ---

test("unit: only a changed weightKg or owner phone, email or address on an existing patient is sensitive", () => {
  const changed = proposals.changedSensitiveUpdateFields;
  assert.equal(typeof changed, "function");
  const existing = { id: "p", ...SEED };
  assert.deepEqual(changed({ id: "p", weightKg: 12 }, existing), ["weightKg"]);
  assert.deepEqual(changed({ id: "p", weightKg: null }, existing), ["weightKg"], "clearing the weight is a change");
  assert.deepEqual(changed({ id: "p", owner: { phone: "555-0199" } }, existing), ["owner.phone"]);
  assert.deepEqual(changed({ id: "p", owner: { email: "new@example.test", address: "2 Other Road" } }, existing), ["owner.email", "owner.address"]);
  assert.deepEqual(changed({ id: "p", owner: { phone: "" } }, existing), ["owner.phone"], "blanking a phone is a change");
  assert.deepEqual(changed({ id: "p", weightKg: 12, owner: { phone: "1" } }, existing), ["weightKg", "owner.phone"]);
  // Re-sending the current value, omitting the field, or changing other fields is not a sensitive change.
  assert.deepEqual(changed({ id: "p", weightKg: 10, owner: { ...OWNER } }, existing), []);
  assert.deepEqual(changed({ id: "p", breed: "Collie", owner: { name: "Owner Renamed" } }, existing), []);
  assert.deepEqual(changed({ id: "p" }, existing), []);
  // Unset and blank are the same "no value": supplying nothing where nothing is stored is not a change.
  assert.deepEqual(changed({ id: "q", weightKg: null, owner: { phone: "" } }, { id: "q", name: "Tom", species: "cat", owner: { name: "O", phone: null } }), []);
  assert.deepEqual(changed({ id: "q", weightKg: 4 }, { id: "q", name: "Tom", species: "cat", weightKg: null }), ["weightKg"]);
  // A new patient (no existing record) is never held.
  assert.deepEqual(changed({ name: "New", species: "cat", weightKg: 4, owner: { phone: "555" } }, null), []);
});

// --- Integration: the real intake planner and the real store, on SQLite and (with VET_PG_TEST_URL) PostgreSQL ---

const ADAPTERS = {
  SQLite: async (t) => { const temp = await createTempStore(); t.after(() => temp.close()); return temp.store; },
  ...(process.env.VET_PG_TEST_URL ? { PostgreSQL: async (t) => {
    const { authority, directory } = await postgresFactory(t);
    return createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"),
      authority, clinicLocation: TEST_CLINIC_LOCATION });
  } } : {}),
};

// The MCP server's clinic-scoped pipeline: raw-key filter, plan, hold sensitive updates against the current record, commit.
async function scopedIntake(store, filename, content) {
  const { allowed, needsProposal } = proposals.safeIntakeRows(parseUpload(filename, content).records);
  const plan = await proposals.holdSensitiveUpdates(store, await planIntake(store, allowed.map((item) => item.record)));
  plan.items = plan.items.map((item) => ({ ...item, row: allowed[item.row - 1].row }));
  plan.rejected = [...plan.rejected.map((item) => ({ ...item, row: allowed[item.row - 1].row })), ...needsProposal];
  return commitIntake(store, plan, {});
}
const heldRows = (summary) => summary.rejected.filter((r) => r.errors.includes(HELD)).map((r) => r.row).sort((a, b) => a - b);
// #88 rejects every row for a patient that appears more than once in one file, so each case uses its own patient.
// Each seeded patient has the same weight and contacts as SEED, with its own pet and owner name.
async function seedPatients(store, count) {
  const patients = [];
  for (let n = 1; n <= count; n++) {
    patients.push(await store.upsertPatient({ ...SEED, name: `Rex ${n}`, owner: { ...OWNER, name: `Owner ${n}` } }));
  }
  return patients;
}
async function assertUnchanged(store, patient) {
  const after = await store.findPatient({ id: patient.id });
  assert.equal(after.weightKg, SEED.weightKg, patient.name);
  assert.deepEqual({ phone: after.owner.phone, email: after.owner.email, address: after.owner.address },
    { phone: OWNER.phone, email: OWNER.email, address: OWNER.address }, patient.name);
}

for (const [adapter, makeStore] of Object.entries(ADAPTERS)) {
  test(`integration (${adapter}): weight and owner contact changes on existing patients are held; unchanged values and new patients commit`, async (t) => {
    const store = await makeStore(t);
    const [p1, p2, p3, p4, p5] = await seedPatients(store, 5);
    const tom = await store.upsertPatient({ name: "Tom", species: "cat", weightKg: 4, owner: { name: "Owner Two", phone: "555-0200" } });
    const rows = [
      { id: p1.id, weightKg: 12 },                                          // 1 held: weight
      { id: p2.id, owner: { phone: "555-0199" } },                          // 2 held: phone
      { id: p3.id, owner: { email: "changed@example.test" } },              // 3 held: email
      { name: p4.name, species: "dog", owner: { name: p4.owner.name, address: "9 New Road" } }, // 4 held: address, matched by pet + owner name
      { id: p5.id, weightKg: 10, owner: { ...OWNER, name: p5.owner.name }, breed: "Collie" },   // 5 commits: same weight and contacts
      { id: tom.id, breed: "Tabby" },                                         // 6 commits: no sensitive field
      { name: "Newcomer", species: "dog", weightKg: 30, owner: { name: "Owner Three", phone: "555-0300", email: "three@example.test" } }, // 7 created
    ];
    const summary = await scopedIntake(store, "rows.json", JSON.stringify(rows));
    assert.deepEqual(heldRows(summary), [1, 2, 3, 4]);
    assert.deepEqual(summary.rejected.map((r) => r.row).sort((a, b) => a - b), [1, 2, 3, 4], "nothing else is rejected");
    assert.equal(summary.updated, 2);
    assert.equal(summary.created, 1);
    for (const patient of [p1, p2, p3, p4, p5]) await assertUnchanged(store, patient);
    assert.equal((await store.findPatient({ id: p5.id })).breed, "Collie");
    assert.equal((await store.findPatient({ id: tom.id })).breed, "Tabby");
    const created = await store.findPatient({ name: "Newcomer", ownerName: "Owner Three" });
    assert.equal(created.weightKg, 30);
    assert.equal(created.owner.phone, "555-0300");
  });

  test(`integration (${adapter}): disguised and colliding keys cannot change weight or contacts (JSON and CSV)`, async (t) => {
    const store = await makeStore(t);
    const patients = await seedPatients(store, 7);
    const [p1, p2, p3, p4, p5, p6, p7] = patients;
    const json = [
      { id: p1.id, " weightKg": 12 },
      { id: p2.id, "weightKg\t": 13 },
      { id: p3.id, owner: { " phone ": "555-0911" } },
      { id: p4.id, owner: { phone: OWNER.phone, " phone": "555-0912" } }, // colliding keys: the later one is what would be saved
      { id: p5.id, owner: { "email\u0007": "x@example.test" } },
    ];
    const fromJson = await scopedIntake(store, "rows.json", JSON.stringify(json));
    assert.deepEqual(heldRows(fromJson), [1, 2, 3, 4, 5]);
    assert.equal(fromJson.updated, 0);
    const fromCsv = await scopedIntake(store, "rows.csv", `id," weightKg",owner.address\n${p6.id},14,\n${p7.id},,10 Csv Street\n`);
    assert.deepEqual(heldRows(fromCsv), [1, 2]);
    assert.equal(fromCsv.updated, 0);
    for (const patient of patients) await assertUnchanged(store, patient);
  });

  test(`integration (${adapter}): a file with two rows for one patient is rejected as a duplicate and changes nothing (#88)`, async (t) => {
    const store = await makeStore(t);
    const [p1] = await seedPatients(store, 1);
    const summary = await scopedIntake(store, "rows.json", JSON.stringify([{ id: p1.id, weightKg: 12 }, { id: p1.id, breed: "Collie" }]));
    assert.equal(summary.updated, 0);
    assert.deepEqual(summary.rejected.map((r) => r.row).sort((a, b) => a - b), [1, 2]);
    for (const r of summary.rejected) assert.match(r.errors.join(" "), /the same patient is in rows 1, 2/);
    await assertUnchanged(store, p1);
    assert.equal((await store.findPatient({ id: p1.id })).breed, p1.breed, "the non-sensitive row is not saved either");
  });
}

// --- End-to-end: the real clinic-scoped stdio MCP server, through the installed SDK client ---

test("e2e: clinic-scoped MCP bulk_intake holds weight and owner contact changes for a staff proposal and saves the rest", async (t) => {
  // One patient per row: #88 rejects a file that names the same patient twice.
  const temp = await createTempStore({ patients: ["p-rex1", "p-rex2", "p-rex3"].map((id, n) => ({ id, ...SEED, name: `Rex ${n + 1}`, owner: { ...OWNER, name: `Owner ${n + 1}` } })) });
  t.after(() => temp.close());
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VET_")));
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve("agent-home/mcp/server.js")], cwd: temp.directory,
    stderr: "pipe", env: { ...clean, VET_MODE: "development", VET_DATA_DIR: path.dirname(temp.patientsPath), VET_CLINIC_ID: "north",
      VET_MCP_INTEGRATION_ID: "mcp", VET_MCP_PERMISSIONS: "upload" } });
  const client = new Client({ name: "bulk-sensitive-e2e", version: "1" });
  await client.connect(transport);
  t.after(() => client.close());
  const content = "id,name,species,weightKg,owner.name,owner.phone,breed\n" +
    "p-rex1,,,15,,,\n" +                                    // row 1: weight change, held
    "p-rex2,,,,,555-0777,\n" +                              // row 2: phone change, held
    "p-rex3,,,10,,555-0100,Collie\n" +                      // row 3: unchanged weight and phone, breed saved
    ",Newcomer,cat,3.5,Owner Three,555-0300,\n";            // row 4: new patient with weight and phone
  const result = await client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content } });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const body = result.content[0].text;
  assert.match(body, /Needs a staff proposal for sensitive fields/);
  assert.doesNotMatch(body, /same patient is in rows/, "no row is a duplicate");
  assert.doesNotMatch(body, /555-0777/, "the held value is not echoed");
  const rex1 = await temp.store.findPatient({ id: "p-rex1" });
  assert.equal(rex1.weightKg, 10);
  const rex2 = await temp.store.findPatient({ id: "p-rex2" });
  assert.equal(rex2.owner.phone, OWNER.phone);
  const rex3 = await temp.store.findPatient({ id: "p-rex3" });
  assert.equal(rex3.weightKg, 10);
  assert.equal(rex3.breed, "Collie");
  const created = await temp.store.findPatient({ name: "Newcomer", ownerName: "Owner Three" });
  assert.equal(created.weightKg, 3.5);
  assert.equal(created.owner.phone, "555-0300");
});
