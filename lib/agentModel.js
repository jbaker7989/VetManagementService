// Optional model pin shared by every agent session (the clinic agent and the Rx recommendation agent), so the
// agents of one deployment always run on the same, explicitly chosen model. With VET_AGENT_PROVIDER and
// VET_AGENT_MODEL unset, pi-coding-agent's own default model and credentials apply (previous behaviour).
// OPENROUTER_API_KEY is handed to the runtime for the openrouter provider; other providers use pi's own auth.

export function configuredModel(env = process.env) {
  const provider = env.VET_AGENT_PROVIDER?.trim();
  const id = env.VET_AGENT_MODEL?.trim();
  if (!provider && !id) return null;
  if (!provider || !id) throw new Error("Set both VET_AGENT_PROVIDER and VET_AGENT_MODEL, or neither");
  return { provider, id };
}

export async function pinConfiguredModel(session, env = process.env) {
  const pin = configuredModel(env);
  if (!pin) return null;
  const model = session.modelRuntime.getModel(pin.provider, pin.id);
  if (!model) throw new Error(`Unknown agent model ${pin.provider}/${pin.id}`);
  if (pin.provider === "openrouter" && env.OPENROUTER_API_KEY) await session.modelRuntime.setRuntimeApiKey(pin.provider, env.OPENROUTER_API_KEY);
  await session.setModel(model);
  return pin;
}
