import assert from "node:assert/strict";
import path from "node:path";
import pg from "pg";
import { createAgentJobs } from "../../lib/agents/jobs.js";
import { JOBS_TABLE } from "../../lib/agents/jobRecords.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDurableState } from "../../lib/durableState.js";
import { createPostgresAuthority } from "../../lib/storage/postgresAuthority.js";
import { createStore } from "../../lib/store.js";
import { createWorkflowAudit } from "../../lib/workflowAudit.js";
import { bridgeRef, CLINIC, rolloutFixture } from "./hopRollout.js";
import { ADMIN, ANSWERS, EXEC, PATIENT, VISIT } from "./ma15.js";
import { evidenceGate } from "./specialistEvidence.js";

const legacyRevision = "87026260be40c646cbefa0ab0714e3fc517d3035";
export const AGENT = "visit-summary";
export const admin = { ...ADMIN, clinicId: CLINIC };
const executor = { ...EXEC, clinicId: CLINIC };

export async function withRollout(t, exercise) {
  const f = await rolloutFixture(t);
  const credentials = { app: f.roles.legacy, reader: f.roles.oldArchive };
  const startLegacy = () => f.start(legacyRevision, credentials);
  const legacy = await startLegacy();
  await legacy.ask("migrate");
  await legacy.ask("bind", CLINIC);
  assert.equal(await legacy.ask("runJob", CLINIC), false, "the pinned worker can claim against the original authority");
  const migrator = await f.start();
  await migrator.ask("migrate");
  await migrator.stop();

  const closers = [];
  const calls = [];
  function startCurrent() {
    const pool = new pg.Pool({ connectionString: f.loginUrl(f.roles.bridge), max: 2 });
    const authority = createPostgresAuthority({ pool });
    const store = createStore({ authority, patientsPath: path.join(f.directory, "patients.json"), visitsPath: path.join(f.directory, "visits.json") });
    const state = createDurableState({ authority });
    const workflow = createWorkflowAudit({ dataStore: store, executor });
    const gate = createApprovalGate({ store, state, workflow, executor });
    const roster = { list: async () => [], listSync: () => [] };
    const jobs = createAgentJobs({ evaluation: evidenceGate(store), store, state, workflow, approvals: gate, clinicId: CLINIC, roster, env: {},
      runModel: async ({ agentId }) => { calls.push(agentId); return JSON.stringify(ANSWERS[agentId]); } });
    let closing;
    const close = () => closing ??= gate.releaseLocal().then(() => store.close());
    closers.push(close);
    return { store, state, workflow, gate, jobs, roster, close };
  }

  const current = startCurrent();
  const set = (state, actor = admin) => current.store.setAgentState(AGENT, state, { actor, reason: "testing" });
  const rowFor = async (visitId) => (await current.state.list(JOBS_TABLE, { anyAge: true }))
    .find(({ data }) => data.visitId === visitId && data.agentId === AGENT);
  const newVisit = async () => {
    const patient = await current.store.upsertPatient(PATIENT, { source: "ui", actor: admin });
    return current.store.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor: admin });
  };
  const closeVisit = (id) => current.store.upsertVisit({ id, status: "closed" }, { source: "ui", actor: admin });
  async function activateAfterDrain() {
    const bridge = await f.start(await bridgeRef());
    await bridge.ask("ready");
    await bridge.ask("archive", CLINIC);
    await f.sealLogins();
    await assert.rejects(f.activate(), (error) => /legacy or unconfirmed sessions/i.test(error.stderr));
    const pid = await legacy.ask("pid");
    assert.equal((await f.owner.query("SELECT pg_terminate_backend($1, 5000) AS killed", [pid])).rows[0].killed, true);
    await f.activate();
    return bridge;
  }
  try {
    await exercise({ legacy, startLegacy, current, startCurrent, set, rowFor, newVisit, closeVisit, calls, activateAfterDrain });
  } finally {
    for (const close of closers.toReversed()) await close();
  }
}
