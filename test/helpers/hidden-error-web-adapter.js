import { approvalGate, store } from "../../lib/agentSession.js";
import { hiddenFault } from "./hidden-error-fixture.js";

export * from "../../lib/agentSession.js";

store.upsertPatient = async (_params, context) => { throw hiddenFault(context.source); };
const snapshot = store.snapshot;
store.snapshot = (trigger, options) => {
  if (trigger === "shutdown") throw hiddenFault("final snapshot");
  return snapshot(trigger, options);
};

export async function getOrCreateSession(sessionId, context, actor, run) {
  return {
    subscribe: () => () => {},
    abort() {},
    async prompt(message) {
      if (message === "Queue a synthetic proposal") {
        await approvalGate.propose(sessionId, "upsert_patient", { name: "Synthetic Proposal Record", species: "cat" }, context, actor, { run });
        return;
      }
      throw hiddenFault("chat session");
    },
  };
}
