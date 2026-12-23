// #43: the interim Rx agent off switch and the post-deploy prescription smoke test.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rxAgentEnabled } from "../lib/rxAgent.js";
import { createVetTools, sessionToolNames, TOOL_NAMES } from "../lib/tools.js";
import { runPrescriptionSmoke, SMOKE_MEDICATION, SMOKE_PATIENT } from "../scripts/smoke-prescription.js";
import { createTempStore } from "./helpers/app.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCATION = "Smoke Clinic, 1 Test St, Testville";
const roster = (vets = [{ id: "vet-001", name: "Dr. Priya Nair" }]) => ({ list: async () => vets });

// --- Rx off switch ----------------------------------------------------------------------------------------

test("the Rx agent is off unless VET_RX_AGENT_ENABLED is exactly true; anything else stops startup", () => {
  for (const off of [{}, { VET_RX_AGENT_ENABLED: "" }, { VET_RX_AGENT_ENABLED: "false" }]) assert.equal(rxAgentEnabled(off), false, JSON.stringify(off));
  assert.equal(rxAgentEnabled({ VET_RX_AGENT_ENABLED: "true" }), true);
  for (const bad of ["TRUE", "1", "yes", "on", " true", "false "]) {
    assert.throws(() => rxAgentEnabled({ VET_RX_AGENT_ENABLED: bad }), /must be "true" or "false"/, bad);
  }
});

test("the clinic agent has no consult_rx_agent tool in either switch state", () => {
  assert.deepEqual(sessionToolNames("chat"), TOOL_NAMES.chat);
  assert.deepEqual(sessionToolNames("chat", { rxEnabled: true }), TOOL_NAMES.chat);
  assert.deepEqual(sessionToolNames("intake", { rxEnabled: true }), TOOL_NAMES.intake);
  const off = createVetTools({}, async () => ({ approved: false }), "chat");
  assert.equal(off.some((tool) => tool.name === "consult_rx_agent"), false);
  const on = createVetTools({}, async () => ({ approved: false }), "chat", { consultRx: async () => ({ ok: true, answer: "x" }) });
  assert.equal(on.some((tool) => tool.name === "consult_rx_agent"), false);
});

test("the server's agent sessions follow the switch, and an invalid value refuses to start", () => {
  const probe = (value) => spawnSync(process.execPath, ["--input-type=module", "-e",
    "const m = await import('./lib/agentSession.js'); console.log(JSON.stringify({ enabled: m.rxEnabled, agent: m.rxAgent !== null }));"], {
    cwd: root, encoding: "utf8", env: { ...process.env, VET_RX_AGENT_ENABLED: value, VET_DATA_DIR: "", VET_CLINIC_ID: "" },
  });
  assert.deepEqual(JSON.parse(probe("").stdout), { enabled: false, agent: false });
  assert.deepEqual(JSON.parse(probe("true").stdout), { enabled: true, agent: true });
  const invalid = probe("yes");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /VET_RX_AGENT_ENABLED must be "true" or "false"/);
});

// --- Prescription smoke test ------------------------------------------------------------------------------

async function smokeDir(t, seed = {}) {
  const temp = await createTempStore(seed);
  await temp.store.close(); // the smoke test opens the store itself, as the deployed container does
  t.after(() => temp.close());
  return { temp, dataDir: path.dirname(temp.patientsPath) };
}

test("smoke test records a complete prescription on one reused synthetic patient and visit", async (t) => {
  const { temp, dataDir } = await smokeDir(t, { patients: [{ id: "p-0001", name: "Real Pet", species: "cat", owner: { name: "Real Owner" } }] });
  const env = { VET_CLINIC_LOCATION: LOCATION };
  const first = await runPrescriptionSmoke({ dataDir, env, roster: roster() });
  assert.equal(first.ok, true, JSON.stringify(first.checks));
  assert.equal(first.mode, "full");
  assert.deepEqual(first.checks.map((c) => c.name), [
    "FDA catalog within age limit", "clinic location configured", "veterinarian roster readable", "store ready", "medication saved",
    "prescribedBy is the roster veterinarian", "ownerName comes from the patient record", "location is VET_CLINIC_LOCATION", "prescribedAt is the save time",
  ]);
  const second = await runPrescriptionSmoke({ dataDir, env, roster: roster() });
  assert.equal(second.ok, true);
  assert.deepEqual([second.patientId, second.visitId], [first.patientId, first.visitId], "later runs reuse the same smoke records");
  assert.equal(second.medicationCount, 2);

  const patients = await temp.store.listPatients();
  assert.equal(patients.length, 2, "exactly one synthetic patient was added");
  const smoke = patients.find((p) => p.id === first.patientId);
  assert.equal(smoke.name, SMOKE_PATIENT.name);
  assert.match(smoke.distinguishingCharacteristics, /Synthetic record/);
  const [visit] = (await temp.store.listVisits()).filter((v) => v.id === first.visitId);
  assert.ok(visit.medications.every((m) => m.name === SMOKE_MEDICATION && m.location === LOCATION && m.ownerName === SMOKE_PATIENT.ownerName));
  assert.equal((await temp.store.listVisits()).filter((v) => v.patientId === "p-0001").length, 0, "real records are untouched");
  const events = await temp.store.listAuditEvents({});
  assert.ok(events.filter((e) => e.action.startsWith("visit.")).every((e) => e.actor.id === "deploy-smoke"), "attributed to the deploy-smoke principal");
});

test("smoke test fails without writing when the clinic location or roster is missing", async (t) => {
  const { temp, dataDir } = await smokeDir(t);
  const noLocation = await runPrescriptionSmoke({ dataDir, env: {}, roster: roster() });
  assert.equal(noLocation.ok, false);
  assert.match(noLocation.checks.find((c) => !c.ok).detail, /VET_CLINIC_LOCATION/);
  const noRoster = await runPrescriptionSmoke({ dataDir, env: { VET_CLINIC_LOCATION: LOCATION }, roster: { list: async () => { throw new Error("Cannot read veterinarian roster"); } } });
  assert.equal(noRoster.ok, false);
  const emptyRoster = await runPrescriptionSmoke({ dataDir, env: { VET_CLINIC_LOCATION: LOCATION }, roster: roster([]) });
  assert.equal(emptyRoster.ok, false);
  assert.deepEqual(await temp.store.listPatients(), []);
});

test("--config-only checks configuration and the store but never writes", async (t) => {
  const { temp, dataDir } = await smokeDir(t);
  const ok = await runPrescriptionSmoke({ dataDir, env: { VET_CLINIC_LOCATION: LOCATION }, roster: roster(), configOnly: true });
  assert.deepEqual([ok.ok, ok.mode, ok.checks.length], [true, "config-only", 4]);
  const bad = await runPrescriptionSmoke({ dataDir, env: {}, roster: roster(), configOnly: true });
  assert.equal(bad.ok, false);
  assert.deepEqual(await temp.store.listPatients(), []);
  assert.deepEqual(await temp.store.listVisits(), []);
});

test("smoke test works on a clinic-bound volume using the clinic's system identity", async (t) => {
  const bound = await createTempStore();
  t.after(() => bound.close());
  // Bind a fresh volume to clinic "north", then run the smoke test with the matching clinic identity.
  await bound.store.bindClinic("north");
  await bound.store.close();
  const boundDir = path.dirname(bound.patientsPath);
  const ok = await runPrescriptionSmoke({ dataDir: boundDir, env: { VET_CLINIC_LOCATION: LOCATION, VET_CLINIC_ID: "north" }, roster: roster() });
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  const wrong = await runPrescriptionSmoke({ dataDir: boundDir, env: { VET_CLINIC_LOCATION: LOCATION, VET_CLINIC_ID: "south" }, roster: roster() });
  assert.equal(wrong.ok, false, "a smoke run under another clinic's identity is refused");
});

test("the CLI prints one JSON line and exits non-zero on failure", async (t) => {
  const { dataDir } = await smokeDir(t);
  const run = (env) => spawnSync(process.execPath, ["scripts/smoke-prescription.js", "--data-dir", dataDir], { cwd: root, encoding: "utf8", env: { ...process.env, VET_CLINIC_LOCATION: "", VET_CLINIC_ID: "", VET_DATA_DIR: "", ...env } });
  const failed = run({});
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).ok, false);
  assert.match(failed.stderr, /FAIL clinic location configured/);
  const passed = run({ VET_CLINIC_LOCATION: LOCATION });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(JSON.parse(passed.stdout).ok, true);
});

test('FDA catalog age smoke check warns or fails in both full and config-only modes', async(t)=>{
  const {temp,dataDir}=await smokeDir(t);
  const currentTime=Date.now();
  for(const configOnly of [true,false]) for(const days of [366,190,191,365]) {
    const asOf=new Date(currentTime-days*86400000).toISOString().slice(0,10);
    const catalogManifest={catalogVersion:asOf.slice(0,7),sources:{ecfr:{asOf}}};
    const before=await temp.store.listVisits();
    const outcome=await runPrescriptionSmoke({dataDir,env:{VET_CLINIC_LOCATION:LOCATION},roster:roster(),configOnly,catalogManifest,now:()=>currentTime});
    const age=outcome.checks.find(c=>c.name==='FDA catalog within age limit');
    assert.ok(age);assert.equal(age.ok,days<=365);assert.equal(age.warning,days>190&&days<=365);
    assert.equal(outcome.ok,days<=365,JSON.stringify(outcome.checks));
    if(days>365||configOnly) assert.deepEqual(await temp.store.listVisits(),before,'blocked and config-only checks write nothing');
  }
  assert.equal((await temp.store.listPatients()).length,1);
});
