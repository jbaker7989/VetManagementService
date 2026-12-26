// The models every agent session may use (the clinic agent, the Rx recommendation agent and the specialists), so the
// agents of one deployment always run on explicitly chosen models. #214 HA-10 (K1): VET_AGENT_MODELS is an ordered,
// comma-separated `provider/id` list (the first slash separates the provider; ids may contain slashes). Unset, the
// VET_AGENT_PROVIDER/VET_AGENT_MODEL pair is a one-item list, so existing deployments are unchanged; with neither,
// pi-coding-agent's own default model and credentials apply (previous behaviour). Which listed model serves a request
// is decided by lib/agents/providerPool.js. OPENROUTER_API_KEY is handed to the runtime for the openrouter provider and
// OPENAI_API_KEY for openai; other providers use pi's own auth.

const PROVIDER = /^[A-Za-z0-9._-]{1,64}$/;
const MODEL_ID = /^[A-Za-z0-9._:/@+-]{1,128}$/;
const API_KEYS = Object.freeze({ openrouter: "OPENROUTER_API_KEY", openai: "OPENAI_API_KEY" });

// Value-free: the message names the variable and the entry's position, never the entry.
export function parseModelList(raw) {
  const entries = String(raw).split(",").map((entry) => entry.trim());
  const models = entries.map((entry, index) => {
    const slash = entry.indexOf("/");
    const provider = entry.slice(0, slash);
    const id = entry.slice(slash + 1);
    if (slash < 1 || !PROVIDER.test(provider) || !MODEL_ID.test(id)) throw new Error(`VET_AGENT_MODELS entry ${index + 1} must be provider/model-id`);
    return { provider, id };
  });
  if (new Set(models.map((m) => `${m.provider}/${m.id}`)).size !== models.length) throw new Error("VET_AGENT_MODELS lists a model twice");
  return models;
}

export function configuredModels(env = process.env) {
  const list = env.VET_AGENT_MODELS?.trim();
  if (list) return parseModelList(list);
  const provider = env.VET_AGENT_PROVIDER?.trim();
  const id = env.VET_AGENT_MODEL?.trim();
  if (!provider && !id) return [];
  if (!provider || !id) throw new Error("Set both VET_AGENT_PROVIDER and VET_AGENT_MODEL, or neither");
  return [{ provider, id }];
}

// The primary: the first configured model (null when nothing is configured).
export function configuredModel(env = process.env) {
  return configuredModels(env)[0] ?? null;
}

export function providerApiKey(provider, env = process.env) {
  return Object.hasOwn(API_KEYS, provider) ? env[API_KEYS[provider]] || undefined : undefined;
}

export const sameModel = (a, b) => Boolean(a && b && a.provider === b.provider && a.id === b.id);

// Points one session at one model, with the provider's environment key (in memory only) when one is set.
export async function applyModel(session, pin, env = process.env) {
  const model = session.modelRuntime.getModel(pin.provider, pin.id);
  if (!model) throw new Error(`Unknown agent model ${pin.provider}/${pin.id}`);
  const key = providerApiKey(pin.provider, env);
  if (key) await session.modelRuntime.setRuntimeApiKey(pin.provider, key);
  await session.setModel(model);
  return pin;
}

export async function pinConfiguredModel(session, env = process.env) {
  const pin = configuredModel(env);
  if (!pin) return null;
  return applyModel(session, pin, env);
}
