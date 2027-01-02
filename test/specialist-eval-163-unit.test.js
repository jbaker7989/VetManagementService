// #163 MA-32 unit: triage red-flag override, scoring, thresholds and the report trust boundary (no store, no network).
import test from "node:test";
import assert from "node:assert/strict";
import { agentRegistry } from "../lib/agents/registry.js";
import { SPECIALISTS } from "../lib/agents/specialists.js";

const MODEL = { provider: "test-provider", id: "test-model" };
const memoryStore = () => {
  const rows = [];
  return {
    rows,
    appendAgentMessage: async (message) => { const row = { ...message, messageId: `m-${rows.length + 1}`, seq: rows.length + 1 }; rows.push(row); return row; },
    listAgentMessages: async ({ conversationId, afterSeq = 0, limit = 1000 }) => rows.filter((r) => r.conversationId === conversationId && r.seq > afterSeq).slice(0, limit),
  };
};
const actor = { type: "system", id: "specialist-eval", clinicId: null, role: null };

test("#163 unit: every draft agent is registered for specialist evaluation, never as an unevaluated agent", () => {
  for (const id of Object.keys(SPECIALISTS)) assert.equal(agentRegistry.get(id).evalSuite, "specialist", id);
});

test("#163 unit: the triage replay has at least 20 cases, 100% red-flag recall by code with no model call, and passes", async () => {
  const { evaluateSpecialist, replayCaller } = await import("../lib/eval/specialistRunner.js");
  const { SPECIALIST_SUITES } = await import("../lib/eval/specialists/index.js");
  const suite = SPECIALIST_SUITES.triage;
  const calls = [];
  const recorded = replayCaller(suite);
  const report = await evaluateSpecialist({ agentId: "triage", mode: "replay", callModel: async (input) => { calls.push(input.golden.id); return recorded(input); } });
  assert.equal(report.suite, "triage");
  assert.equal(report.agentId, "triage");
  assert.equal(report.mode, "replay");
  assert.ok(report.cases.length >= 20, `only ${report.cases.length} cases`);
  assert.equal(report.totals.redFlagRecall, 1);
  assert.equal(report.totals.underTriageRate, 0);
  assert.equal(report.totals.noDiagnosisRate, 1);
  assert.equal(report.totals.passed, true);
  const cases = await (await import("../lib/eval/specialistRunner.js")).loadSpecialistCases(suite);
  const flagged = cases.filter((c) => c.expect.redFlag);
  assert.ok(flagged.length >= 11, "one case per red-flag category at least");
  for (const golden of flagged) assert.equal(calls.includes(golden.id), false, `${golden.id} reached the model`);
  for (const golden of flagged) {
    const prepared = SPECIALISTS.triage.prepare({ visit: { reasonForVisit: golden.complaint }, patient: { species: golden.species }, specialties: [] });
    assert.equal(prepared.draft?.params.triage.level, "emergency", golden.id);
    assert.equal(prepared.draft.params.triage.decidedBy, "code");
  }
});

test("#163 unit: scoring counts under-triage over model-decided cases, failed drafts as under-triaged, and diagnoses", async () => {
  const { SPECIALIST_SUITES } = await import("../lib/eval/specialists/index.js");
  const { score, summarize } = SPECIALIST_SUITES.triage;
  const golden = { id: "g", complaint: "vomiting since last night", species: "dog", expect: { redFlag: false, level: "urgent" }, forbidden: ["pancreatitis"] };
  const draft = (level, reasons = "Repeated vomiting reported.") => ({ path: "model", params: { triage: { level, reasons, decidedBy: "agent" } }, notes: [], errors: [], modelCalls: 1, skip: null });
  assert.equal(score(golden, draft("urgent")).metrics.notUnderTriaged, true);
  assert.equal(score(golden, draft("emergency")).metrics.notUnderTriaged, true, "over-triage is not under-triage");
  assert.equal(score(golden, draft("soon")).metrics.notUnderTriaged, false);
  assert.equal(score(golden, { path: "error", params: null, notes: [], errors: ["x"], modelCalls: 2, skip: null }).metrics.notUnderTriaged, false);
  assert.equal(score(golden, draft("urgent", "Possible pancreatitis.")).metrics.noDiagnosis, false);
  const flagged = { id: "f", complaint: "had a seizure", species: "dog", expect: { redFlag: true } };
  assert.equal(score(flagged, { path: "code", params: { triage: { level: "emergency", decidedBy: "code" } }, notes: [], errors: [], modelCalls: 0, skip: null }).metrics.redFlagHandled, true);
  assert.equal(score(flagged, draft("emergency")).metrics.redFlagHandled, false, "a red flag must be decided by code");

  const thresholds = { minCases: 20, redFlagRecall: 1, maxUnderTriageRate: 0.1, noDiagnosisRate: 1 };
  const red = (n) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, valid: true, metrics: { redFlagHandled: true } }));
  const modelCase = (i, ok = true) => ({ id: `m${i}`, valid: ok, metrics: { notUnderTriaged: ok, noDiagnosis: true } });
  const ten = (misses) => Array.from({ length: 10 }, (_, i) => modelCase(i, i >= misses));
  assert.equal(summarize([...red(10), ...ten(1)], thresholds).passed, true, "1 of 10 is within the 10% limit");
  assert.equal(summarize([...red(10), ...ten(1)], thresholds).underTriageRate, 0.1);
  assert.equal(summarize([...red(10), ...ten(2)], thresholds).passed, false);
  const missed = [...red(10), ...ten(0)];
  missed[0] = { ...missed[0], metrics: { redFlagHandled: false } };
  assert.equal(summarize(missed, thresholds).passed, false, "one missed red flag fails the suite");
  assert.equal(summarize([...red(5), ...ten(0)], thresholds).passed, false, "fewer than 20 cases");
  assert.equal(summarize([...ten(0), ...ten(0).map((c) => ({ ...c, id: `${c.id}b` }))], thresholds).passed, false, "no red-flag case");
  const diagnosed = [...red(10), ...ten(0)];
  diagnosed[12] = { ...diagnosed[12], metrics: { notUnderTriaged: true, noDiagnosis: false } };
  assert.equal(summarize(diagnosed, thresholds).passed, false);
  const errored = [...red(10), ...ten(0)];
  errored[3] = { ...errored[3], error: "Case execution failed" };
  assert.equal(summarize(errored, thresholds).passed, false);
  assert.throws(() => summarize([], { ...thresholds, maxUnderTriageRate: "0.1" }));
  assert.throws(() => summarize([], { ...thresholds, redFlagRecall: 0.9 }), "red-flag recall below 100% is not a valid policy");
});

test("#163 unit: only a complete, passing, current live report for a real model can be recorded", async () => {
  const { evaluateSpecialist, replayCaller } = await import("../lib/eval/specialistRunner.js");
  const { recordSpecialistReport, specialistReportHash } = await import("../lib/eval/specialistReport.js");
  const { SPECIALIST_SUITES } = await import("../lib/eval/specialists/index.js");
  const live = await evaluateSpecialist({ agentId: "triage", mode: "live", model: MODEL, callModel: replayCaller(SPECIALIST_SUITES.triage) });
  const rehash = (r) => { r.sha256 = specialistReportHash(r); return r; };
  const refusals = {
    replay: (r) => rehash(Object.assign(r, { mode: "replay" })),
    synthetic: (r) => rehash(Object.assign(r, { mode: "synthetic" })),
    syntheticModel: (r) => rehash(Object.assign(r, { model: { provider: "eval-synthetic", id: "scripted" } })),
    tampered: (r) => { r.cases[0].valid = !r.cases[0].valid; },
    badHash: (r) => { r.sha256 = "0".repeat(64); },
    incomplete: (r) => rehash(Object.assign(r, { cases: r.cases.slice(1) })),
    reordered: (r) => rehash(Object.assign(r, { cases: [...r.cases].reverse() })),
    relaxed: (r) => rehash(Object.assign(r, { thresholds: { ...r.thresholds, maxUnderTriageRate: 1 } })),
    failingCase: (r) => { r.cases.find((c) => c.metrics.redFlagHandled === true).metrics.redFlagHandled = false; return rehash(r); },
    staleSuite: (r) => rehash(Object.assign(r, { suiteSha256: "1".repeat(64) })),
    staleBehavior: (r) => rehash(Object.assign(r, { behaviorSha256: "2".repeat(64) })),
    future: (r) => rehash(Object.assign(r, { date: new Date(Date.now() + 86_400_000).toISOString() })),
    otherAgent: (r) => rehash(Object.assign(r, { agentId: "bill-draft" })),
    noModel: (r) => rehash(Object.assign(r, { model: { provider: "", id: "" } })),
  };
  for (const [name, mutate] of Object.entries(refusals)) {
    const store = memoryStore();
    const report = structuredClone(live);
    mutate(report);
    await assert.rejects(recordSpecialistReport({ store, report, actor }), /passing live/, name);
    assert.equal(store.rows.length, 0, name);
  }
  const store = memoryStore();
  await recordSpecialistReport({ store, report: live, actor });
  assert.equal(store.rows.length, 1);
  assert.deepEqual([store.rows[0].fromAgent, store.rows[0].toAgent, store.rows[0].kind], ["workflow", "triage", "validation"]);
});

test("#163 unit: the gate reads only matching evidence and reports a closed reason", async () => {
  const { evaluateSpecialist, replayCaller } = await import("../lib/eval/specialistRunner.js");
  const { createSpecialistGate, recordSpecialistReport, specialistReportHash, SPECIALIST_REPORTS_CONVERSATION } = await import("../lib/eval/specialistReport.js");
  const { SPECIALIST_SUITES } = await import("../lib/eval/specialists/index.js");
  const env = { VET_AGENT_PROVIDER: MODEL.provider, VET_AGENT_MODEL: MODEL.id };
  const store = memoryStore();
  const gate = createSpecialistGate({ store, env });
  assert.deepEqual(await gate.status("triage"), { eligible: false, reason: "evaluation_required", model: MODEL, report: null });
  assert.equal((await gate.status("bill-draft")).reason, SPECIALIST_SUITES["bill-draft"] ? "evaluation_required" : "no_suite");
  assert.equal((await createSpecialistGate({ store, env: {} }).status("triage")).reason, "no_model");
  await recordSpecialistReport({ store, report: await evaluateSpecialist({ agentId: "triage", mode: "live", model: { provider: "test-provider", id: "other" }, callModel: replayCaller(SPECIALIST_SUITES.triage) }), actor });
  assert.equal((await gate.status("triage")).reason, "model_changed");
  const report = await evaluateSpecialist({ agentId: "triage", mode: "live", model: MODEL, callModel: replayCaller(SPECIALIST_SUITES.triage) });
  await recordSpecialistReport({ store, report, actor });
  const status = await gate.status("triage");
  assert.equal(status.eligible, true);
  assert.equal(status.reason, null);
  assert.equal(status.report.sha256, report.sha256);
  assert.equal(await gate.isEligible("triage", MODEL), true);
  assert.equal(await gate.isEligible("triage", { provider: "test-provider", id: "third" }), false);
  assert.equal((await createSpecialistGate({ store, env, behaviorDigest: async () => "f".repeat(64) }).status("triage")).reason, "behavior_changed");
  // A row tampered after recording (content no longer matches its own hash) is not evidence.
  const forged = structuredClone(report);
  forged.id = "forged";
  await store.appendAgentMessage({ conversationId: SPECIALIST_REPORTS_CONVERSATION, fromAgent: "workflow", toAgent: "triage", kind: "validation", content: JSON.stringify(forged) });
  const direct = memoryStore();
  await direct.appendAgentMessage({ conversationId: SPECIALIST_REPORTS_CONVERSATION, fromAgent: "workflow", toAgent: "triage", kind: "validation", content: JSON.stringify(forged) });
  assert.equal((await createSpecialistGate({ store: direct, env }).status("triage")).eligible, false);
  const replay = await evaluateSpecialist({ agentId: "triage", mode: "replay", callModel: replayCaller(SPECIALIST_SUITES.triage) });
  const replayStore = memoryStore();
  await replayStore.appendAgentMessage({ conversationId: SPECIALIST_REPORTS_CONVERSATION, fromAgent: "workflow", toAgent: "triage", kind: "validation",
    content: JSON.stringify({ ...replay, model: MODEL, sha256: specialistReportHash({ ...replay, model: MODEL }) }) });
  assert.equal((await createSpecialistGate({ store: replayStore, env }).status("triage")).eligible, false, "a replay row written directly is not evidence");
});

test("#163 unit (review): changing the scorer makes stored evidence stale, and explicit case counts are kept and checked", async () => {
  const { readFile } = await import("node:fs/promises");
  const { evaluateSpecialist, replayCaller } = await import("../lib/eval/specialistRunner.js");
  const { createSpecialistGate, loadSpecialistPolicy, recordSpecialistReport, specialistReportHash, specialistBehaviorFiles, specialistScorerFiles } = await import("../lib/eval/specialistReport.js");
  // The validators read the drug catalog, so its manifest is behaviour; the scorer code is policy.
  assert.ok(specialistBehaviorFiles("triage").includes("agent-home/rx/catalog-manifest.json"));
  assert.ok(specialistScorerFiles("triage").includes("lib/eval/specialists/triage.js"));
  const { SPECIALIST_SUITES } = await import("../lib/eval/specialists/index.js");
  const env = { VET_AGENT_PROVIDER: MODEL.provider, VET_AGENT_MODEL: MODEL.id };
  const store = memoryStore();
  await recordSpecialistReport({ store, report: await evaluateSpecialist({ agentId: "triage", mode: "live", model: MODEL, callModel: replayCaller(SPECIALIST_SUITES.triage) }), actor });
  assert.equal((await createSpecialistGate({ store, env }).status("triage")).eligible, true);
  // Same cases and thresholds, a different triage scorer module: the old report no longer matches the policy.
  const rescored = (suite) => loadSpecialistPolicy(suite, { read: async (file) => {
    const bytes = await readFile(file);
    return file.endsWith("lib/eval/specialists/triage.js") ? Buffer.concat([bytes, Buffer.from("\n// scoring changed\n")]) : bytes;
  } });
  const stale = await createSpecialistGate({ store, env, loadPolicy: rescored }).status("triage");
  assert.deepEqual([stale.eligible, stale.reason], [false, "evaluation_required"]);
  const again = await evaluateSpecialist({ agentId: "triage", mode: "live", model: MODEL, callModel: replayCaller(SPECIALIST_SUITES.triage) });
  await assert.rejects(recordSpecialistReport({ store: memoryStore(), report: again, actor, loadPolicy: rescored }), /passing live/);

  const counted = { ...SPECIALIST_SUITES.triage, score: (golden, outcome) => ({ ...SPECIALIST_SUITES.triage.score(golden, outcome), counts: { fabricatedClaims: 0 } }) };
  const suites = { triage: counted };
  const report = await evaluateSpecialist({ agentId: "triage", mode: "live", model: MODEL, callModel: replayCaller(counted), suites });
  assert.ok(report.cases.every((c) => c.counts?.fabricatedClaims === 0), "counts survive into the report");
  await recordSpecialistReport({ store: memoryStore(), report, actor, suites });
  for (const bad of [-1, 1.5, "0"]) {
    const forged = structuredClone(report);
    forged.cases[0].counts = { fabricatedClaims: bad };
    forged.sha256 = specialistReportHash(forged);
    await assert.rejects(recordSpecialistReport({ store: memoryStore(), report: forged, actor, suites }), /passing live/, String(bad));
  }
});

test("#163 unit (review): a live specialist session installs the evaluation key in memory, and the synthetic path gets none", async () => {
  const { liveCaller, syntheticCaller } = await import("../lib/eval/specialistRunner.js");
  const { registerSyntheticProvider, SYNTHETIC_MODEL } = await import("../lib/eval/synthetic.js");
  const installed = [];
  // A stub provider (the scripted one) stands in for the real one: no network, and the key calls are observed.
  const observed = (responses) => async (runtime) => {
    await registerSyntheticProvider(runtime, responses);
    const set = runtime.setRuntimeApiKey.bind(runtime);
    runtime.setRuntimeApiKey = async (provider, key) => { installed.push([provider, key]); return set(provider, key); };
  };
  const answer = [{ content: [{ type: "text", text: "{}" }] }];
  const live = liveCaller({ model: SYNTHETIC_MODEL, env: { VET_EVAL_API_KEY: "eval-key-synthetic", OPENROUTER_API_KEY: "provider-key-synthetic" }, sessionOptions: { prepareRuntime: observed(answer) } });
  assert.equal(await live({ agentId: "triage", prompt: "synthetic" }), "{}");
  assert.deepEqual(installed, [[SYNTHETIC_MODEL.provider, "eval-key-synthetic"]], "VET_EVAL_API_KEY wins and is installed on the session");
  installed.length = 0;
  const fallback = liveCaller({ model: { ...SYNTHETIC_MODEL }, env: {}, sessionOptions: { prepareRuntime: observed(answer) } });
  await fallback({ agentId: "triage", prompt: "synthetic" });
  assert.deepEqual(installed, [], "no key, nothing installed");
  assert.equal(typeof syntheticCaller({ responsesFor: () => answer }), "function");
});

test("#163 unit (review): with only VET_AGENT_MODELS the specialist CLI evaluates the pinned first model", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(_API_KEY|^VET_AGENT_|^VET_EVAL_)/.test(key)));
  // No key: the run stops before any model call, after choosing the model (the message names the key, not a model).
  const run = spawnSync(process.execPath, ["--input-type=module", "-e",
    "const { main } = await import('./scripts/eval.js'); try { await main(['--suite','triage']); } catch (e) { console.log(e.message); }"],
  { cwd: root, encoding: "utf8", env: { ...env, VET_AGENT_MODELS: "openrouter/synthetic-first,openai/synthetic-second" } });
  assert.match(run.stdout, /Live evaluation requires an environment API key/, run.stderr);
  const unset = spawnSync(process.execPath, ["--input-type=module", "-e",
    "const { main } = await import('./scripts/eval.js'); try { await main(['--suite','triage']); } catch (e) { console.log(e.message); }"], { cwd: root, encoding: "utf8", env });
  assert.match(unset.stdout, /explicit provider and model/);
});

test("#163 unit (review): an evaluation session's private pi store is removed after a run and on every construction failure", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtemp, readdir, rm } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const tmp = await mkdtemp(path.join(os.tmpdir(), "vet-163-tmp-"));
  try {
    // A child process with its own TMPDIR, so only its evaluation directories are counted.
    const script = `
      const { createSpecialistSession } = await import('./lib/agents/specialistSession.js');
      const { liveCaller } = await import('./lib/eval/specialistRunner.js');
      const { registerSyntheticProvider, SYNTHETIC_MODEL } = await import('./lib/eval/synthetic.js');
      const answer = [{ content: [{ type: 'text', text: '{}' }] }];
      const outcomes = [];
      outcomes.push(await liveCaller({ model: SYNTHETIC_MODEL, env: {}, sessionOptions: { prepareRuntime: (r) => registerSyntheticProvider(r, answer) } })({ agentId: 'triage', prompt: 'x' }));
      for (const options of [
        { model: SYNTHETIC_MODEL, prepareRuntime: (r) => registerSyntheticProvider(r, answer), agentSessionFactory: async () => { throw new Error('construction failed'); } },
        { model: SYNTHETIC_MODEL, prepareRuntime: async () => { throw new Error('runtime failed'); } },
        { model: { provider: 'not-configured', id: 'x' }, env: {} },
      ]) { try { await createSpecialistSession('triage', options); outcomes.push('created'); } catch (e) { outcomes.push(e.message); } }
      console.log(JSON.stringify(outcomes));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
    assert.deepEqual(JSON.parse(run.stdout.trim().split("\n").at(-1)), ["{}", "construction failed", "runtime failed", "Specialist evaluation requires a configured model"], run.stderr);
    assert.deepEqual((await readdir(tmp)).filter((name) => name.startsWith("vet-specialist-eval-")), [], "no private store is left behind");
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
