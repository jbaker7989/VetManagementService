import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import pg from "pg";
import { createApp } from "../server.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createPostgresAuthority } from "../lib/storage/postgresAuthority.js";
import { createStore } from "../lib/store.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { releaseSchemaProbe } from "../scripts/rolling-deploy.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { handoffRegistry } from "./helpers/handoffRegistry.js";
import { ANSWERS, PATIENT, VISIT } from "./helpers/ma15.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { ACTOR, bridgeRef, CLINIC, LEGACY, LEGACY_SHA, PG_SKIP, rolloutFixture } from "./helpers/hopRollout.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

test("#342 PostgreSQL E2E AC1/AC3/AC4: explicit activation fences open legacy readers before a real worker writes hops", { skip: PG_SKIP, timeout: 90_000 }, async (t) => {
  const f = await rolloutFixture(t);
  const legacyCredentials = { app: f.roles.legacy, reader: f.roles.oldArchive };
  const old = await f.start(LEGACY_SHA, legacyCredentials);
  await old.ask("migrate");
  await old.ask("bind", CLINIC);
  await old.ask("append", LEGACY);
  await old.ask("archive", CLINIC);
  const current = await f.start(process.env.VET_342_APP_REF);
  await current.ask("migrate");
  await f.assertOverlap(old, current);

  const bridgeSha = await bridgeRef();
  const prior = await f.start(bridgeSha);
  await prior.ask("ready");
  await prior.ask("archive", CLINIC);
  const preActivationRollback = await f.start(LEGACY_SHA, legacyCredentials);
  await preActivationRollback.ask("ready");
  assert.deepEqual(await preActivationRollback.ask("verify"), { ok: true, count: 1 });
  await preActivationRollback.stop();
  assert.equal((await f.preflight(LEGACY_SHA, releaseSchemaProbe, f.roles.legacy)).minAppVersion, "1.0.0");
  assert.deepEqual(await f.preflight(LEGACY_SHA, releaseSchemaProbe, f.roles.bridge), { bridgeLoginRefused: true });
  const oldPid = await old.ask("pid");
  await assert.rejects(f.activate(), (error) => /old logins can still connect/i.test(error.stderr));
  await f.sealLogins();
  await assert.rejects(f.activate(), (error) => /legacy or unconfirmed sessions/i.test(error.stderr));
  assert.deepEqual(await old.ask("verify"), { ok: true, count: 1 });
  const before = await f.ledger();
  assert.equal(before.at(-1).min_app_version, "1.0.0");

  // This models PostgreSQL terminating the last already-open legacy backend during a managed drain.
  assert.equal((await f.owner.query("SELECT pg_terminate_backend($1, 5000) AS terminated", [oldPid])).rows[0].terminated, true);
  await assert.rejects(f.activate(), (error) => /legacy or unconfirmed sessions/i.test(error.stderr), "the old archive reader is still connected");
  await f.owner.query("SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = current_database() AND usename = $1", [f.roles.oldArchive]);

  const pool = new pg.Pool({ connectionString: f.loginUrl(f.roles.bridge) });
  const authority = createPostgresAuthority({ pool });
  const store = createStore({ authority, patientsPath: path.join(f.directory, "patients.json"), visitsPath: path.join(f.directory, "visits.json") });
  const cleanup = [() => store.close()];
  try {
    const state = createDurableState({ authority });
    const workflow = createWorkflowAudit({ dataStore: store, executor: ACTOR });
    const approvals = createApprovalGate({ store, state, workflow, executor: ACTOR });
    cleanup.push(() => approvals.cancelAll());
    const actor = { type: "staff", id: "admin-342", role: "admin", clinicId: CLINIC };
    const members = [{ sub: "oidc|admin-342", id: actor.id, role: actor.role }];
    const patient = await store.upsertPatient(PATIENT, { source: "ui", actor });
    const visit = await store.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor });
    const roster = { list: async () => [], listSync: () => [] };
    const calls = [];
    const jobs = createAgentJobs({ evaluation: evidenceGate(store), store, state, approvals, workflow, roster, clinicId: CLINIC, env: {}, registry: handoffRegistry(t),
      runModel: async ({ agentId, depth, handoff }) => {
        calls.push([agentId, depth]);
        if (agentId === "bill-draft") return "synthetic bill";
        const reply = await handoff("bill-draft", "synthetic visit billing");
        assert.equal(reply.text, "synthetic bill");
        return JSON.stringify(ANSWERS["visit-summary"]);
      },
    });
    const provider = await startOidcProvider({ subject: members[0].sub });
    cleanup.push(() => provider.close());
    const app = await serve(createApp({ specialistGate: evidenceGate(store), dataStore: store, state, approvals, workflow, agentJobs: jobs, veterinarians: roster,
      env: clinicEnv({ issuer: provider.issuer, members }), allowLoopbackOIDCForTests: true }));
    cleanup.push(() => app.close());
    const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
    const send = async (method, route, body) => {
      const result = await call(app.base, route, { method, headers, ...(body ? { body } : {}) });
      assert.equal(result.status, 200, `${method} ${route}`);
      return JSON.parse(result.body);
    };
    for (const id of ["visit-summary", "bill-draft"]) await send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" });
    const { sessionId } = await send("POST", "/api/session", {});
    const decision = approvals.propose(sessionId, "upsert_visit", { id: visit.id, status: "closed" }, "chat", actor);
    const actions = await send("GET", `/api/actions?sessionId=${sessionId}`);
    const action = actions.find(({ tool }) => tool === "upsert_visit");
    assert.ok(action);
    await send("POST", `/api/actions/${action.id}/approve`, { sessionId });
    assert.equal((await decision).approved, true);
    assert.equal(await jobs.runOnce(), false);
    assert.deepEqual(calls, []);
    const queued = (await jobs.list(visit.id)).find(({ agentId }) => agentId === "visit-summary");
    assert.deepEqual([queued.status, queued.attempts], ["queued", 0]);
    assert.match((await f.activate()).stdout, /agent hop writes active.*1\.1\.0/i);
    await f.activate();
    await assert.rejects(old.ask("verify"), { code: "STORAGE_UNAVAILABLE" });
    await assert.rejects(old.ask("archive", CLINIC), { code: "ARCHIVE_SOURCE_UNAVAILABLE" });
    const stale = await f.start(LEGACY_SHA, legacyCredentials);
    await assert.rejects(stale.ask("ready"), { code: "STORAGE_UNAVAILABLE" });
    const incompatible = await f.start(LEGACY_SHA);
    await assert.rejects(incompatible.ask("ready"), { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
    assert.equal((await f.preflight(bridgeSha, releaseSchemaProbe, f.roles.bridge)).minAppVersion, "1.1.0");
    // bill-draft can also receive its own visit.closed job. Drain through the normal worker entry.
    for (let runs = 0; await jobs.runOnce(); runs++) assert.ok(runs < 10);
    assert.ok(calls.some(([agent, depth]) => agent === "bill-draft" && depth === 2));
    const conversations = await send("GET", "/api/audit/agent-conversations?limit=20");
    const conversation = conversations.items.find(({ toAgent, visitId }) => toAgent === "visit-summary" && visitId === visit.id);
    assert.ok(conversation);
    const page = await send("GET", `/api/audit/agent-messages?conversationId=${conversation.conversationId}&limit=100`);
    assert.equal(page.chain.ok, true);
    const request = page.items.find((row) => row.depth === 1 && row.kind === "request");
    assert.equal(page.items.find((row) => row.depth === 2 && row.kind === "request").parentMessageId, request.messageId);
    assert.deepEqual(await prior.ask("verify"), page.chain);
    const archived = await prior.ask("archive", CLINIC);
    assert.equal(archived.length, page.chain.count);
    assert.ok(archived.every(({ verified, issues }) => verified && issues.length === 0));
    const exported = await prior.ask("exportArchive", CLINIC);
    assert.deepEqual(await current.ask("verifyArchived", exported), { ok: true, issues: [], rows: page.chain.count });
  } finally {
    for (const close of cleanup.toReversed()) await close();
  }
});
