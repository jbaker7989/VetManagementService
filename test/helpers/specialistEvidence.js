// #163 MA-32 fixture: specialist evaluation evidence through the supported report trust boundary. A passing report is
// produced by the real specialist runner in live mode on a test model whose model calls are answered from the suite's
// recordings (an isolated provider, no network), then recorded with the real recordSpecialistReport and checked by the
// real gate. The only seam is `suites`, a constructor argument: agents whose suite is not registered yet (#167) get a
// one-case placeholder suite that runs the real prepare step. Nothing here is reachable from configuration.
import { SPECIALISTS } from "../../lib/agents/specialists.js";

export const EVAL_MODEL = Object.freeze({ provider: "test-provider", id: "test-model" });
export const EVAL_ENV = Object.freeze({ VET_AGENT_PROVIDER: EVAL_MODEL.provider, VET_AGENT_MODEL: EVAL_MODEL.id });
export const SPECIALIST_AGENT_IDS = Object.freeze(Object.keys(SPECIALISTS));

// Nothing to bill, summarise or remind: each agent's real prepare step declines without a model.
const EMPTY = { visit: { id: "v-placeholder", patientId: "p-placeholder", status: "in-treatment", reasonForVisit: "", treatmentLog: [], medications: [], costs: [] },
  patient: { id: "p-placeholder", name: "Synthetic", species: "dog", owner: { name: "Synthetic owner" } }, fees: [], specialties: [] };
export function placeholderSuite(agentId) {
  return Object.freeze({
    agentId,
    cases: [{ id: `${agentId}-placeholder` }],
    parseCase: (golden) => golden,
    thresholds: { placeholder: true },
    context: () => structuredClone(EMPTY),
    score: (_golden, outcome) => ({ valid: outcome.path === "skip", metrics: { declined: outcome.path === "skip" } }),
    summarize: (cases, thresholds) => {
      if (thresholds?.placeholder !== true) throw new Error("invalid placeholder thresholds");
      return { passed: cases.length > 0 && cases.every((c) => c.valid && !c.error) };
    },
  });
}

export async function testSuites() {
  const { SPECIALIST_SUITES } = await import("../../lib/eval/specialists/index.js");
  return Object.freeze(Object.fromEntries(SPECIALIST_AGENT_IDS.map((id) => [id, SPECIALIST_SUITES[id] ?? placeholderSuite(id)])));
}

// A live report on `model`, answered from the suite's recordings.
export async function passingSpecialistReport(agentId, { model = EVAL_MODEL, suites } = {}) {
  const { evaluateSpecialist, replayCaller } = await import("../../lib/eval/specialistRunner.js");
  const all = suites ?? await testSuites();
  return evaluateSpecialist({ agentId, mode: "live", model, callModel: replayCaller(all[agentId]), suites: all });
}

export async function recordEvidence(store, agentIds = SPECIALIST_AGENT_IDS, { model = EVAL_MODEL, clinicId, suites } = {}) {
  const { recordSpecialistReport } = await import("../../lib/eval/specialistReport.js");
  const all = suites ?? await testSuites();
  // As scripts/eval-record.js does: the operator CLI signs as the clinic the store is bound to.
  const bound = clinicId !== undefined ? clinicId : (await store.getClinicBinding?.())?.authorityClinicId ?? null;
  const actor = { type: "system", id: "specialist-eval", clinicId: bound, role: null };
  for (const agentId of agentIds) await recordSpecialistReport({ store, report: await passingSpecialistReport(agentId, { model, suites: all }), actor, suites: all });
}

export async function evaluationGate(store, { env = EVAL_ENV, suites, ...rest } = {}) {
  const { createSpecialistGate } = await import("../../lib/eval/specialistReport.js");
  return createSpecialistGate({ store, env, suites: suites ?? await testSuites(), ...rest });
}

// The common fixture step: evidence for every draft agent on the test model, and the gate that reads it.
export async function evaluatedGate(store, { agents = SPECIALIST_AGENT_IDS, clinicId, env = EVAL_ENV } = {}) {
  const suites = await testSuites();
  await recordEvidence(store, agents, { clinicId, suites });
  return evaluationGate(store, { env, suites });
}

// Synchronous form for fixtures that build a job runner synchronously: the evidence is recorded (once per clinic
// authority, through the same trust boundary) on the gate's first use, before it answers. Processes that share one
// authority share the evidence, as two replicas of one clinic do.
const recorded = new WeakMap();
export function evidenceGate(store, { agents = SPECIALIST_AGENT_IDS, clinicId, env = EVAL_ENV } = {}) {
  const key = store.authority ?? store;
  let ready;
  const gate = () => ready ??= (async () => {
    const suites = await testSuites();
    if (!recorded.has(key)) recorded.set(key, recordEvidence(store, agents, { clinicId, suites }));
    await recorded.get(key);
    return evaluationGate(store, { env, suites });
  })();
  return { status: async (agentId) => (await gate()).status(agentId), isEligible: async (agentId, model) => (await gate()).isEligible(agentId, model) };
}

// The fixture's own evidence rows and their agent.message audit events, for tests that count a run's messages.
export const notEvidence = (row) => row.conversationId !== "specialist-eval-reports" && row.actor?.id !== "specialist-eval";
