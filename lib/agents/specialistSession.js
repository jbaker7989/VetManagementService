// One stateless model call for a specialist: its own instructions, no tools of any kind, its registry timeout and budget.
import path from "node:path";
import { agentRegistry, AGENT_HOME, readAgentInstructions } from "./registry.js";
import { BudgetExceeded, createBudgetMeter } from "./budget.js";
import { pinConfiguredModel } from "../agentModel.js";

export async function createSpecialistSession(agentId) {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const instructions = await readAgentInstructions(agentId);
  const cwd = path.join(AGENT_HOME, "agents", agentId);
  const loader = new DefaultResourceLoader({ cwd, agentDir: AGENT_HOME, noContextFiles: true,
    agentsFilesOverride: () => ({ agentsFiles: instructions }), skillsOverride: () => ({ skills: [], diagnostics: [] }) });
  await loader.reload();
  const { session } = await createAgentSession({ cwd, agentDir: AGENT_HOME, modelRuntime: await ModelRuntime.create(), resourceLoader: loader,
    sessionManager: SessionManager.inMemory(cwd), tools: [], customTools: [], noTools: "all" });
  await pinConfiguredModel(session);
  return session;
}

export async function runSpecialistModel({ agentId, prompt }, { sessionFactory = createSpecialistSession } = {}) {
  const { timeoutMs, budget } = agentRegistry.get(agentId);
  const session = await sessionFactory(agentId);
  const meter = createBudgetMeter(budget);
  let text = "";
  let stop;
  let timer;
  const unsubscribe = session.subscribe((event) => {
    if (!meter.exceeded && meter.observe(event)) session.abort();
    if (event.type === "message_start" && event.message?.role === "assistant") text = "";
    if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") text += event.assistantMessageEvent.delta;
    if (event.type === "message_end" && event.message?.role === "assistant") stop = event.message.stopReason;
  });
  try {
    await Promise.race([session.prompt(prompt), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), timeoutMs); })]);
  } finally { clearTimeout(timer); unsubscribe(); session.dispose(); }
  if (meter.exceeded) throw new BudgetExceeded(meter.exceeded);
  if (["error", "aborted"].includes(stop)) throw new Error("model request failed");
  return text;
}
