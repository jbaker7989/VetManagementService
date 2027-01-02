// #185 HA-09: a stand-in for #214's provider pool (plan K1), with the same interface:
//   candidates(agentId) -> Promise<[{ provider, id }]>   the models this agent may use right now (async: the real pool
//                          reads recorded eval reports)
//   run(agentId, attempt) -> attempt(model) for each candidate in order; ProviderUnavailableError when none can serve
//   status() -> { providers: [{ provider, state, since, reason }], available }   value-free
// Tests switch providers down and up. An agent whose evalSuite is "none" (the draft agents) only ever gets the first
// configured model (K2), so it never fails over to a secondary. At integration Codex replaces this with the real pool.
import { agentRegistry } from "../../lib/agents/registry.js";
import { PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE_MESSAGE } from "../../lib/agents/providerOutage.js";

export class ProviderUnavailableError extends Error {
  constructor() {
    super(PROVIDER_UNAVAILABLE_MESSAGE);
    this.name = "ProviderUnavailableError";
    this.code = PROVIDER_UNAVAILABLE;
    this.expose = true;
    this.status = 503;
  }
}

const FAILOVER = /^(timeout|server_error|rate_limited|connection)$/;

export function createProviderPoolStub({ models = [{ provider: "stub-a", id: "model-a" }], now = Date.now } = {}) {
  const open = new Map(); // provider -> { since, reason }
  const calls = [];
  const configured = models.map((model) => ({ ...model }));
  const usable = (model) => !open.has(model.provider);
  async function candidates(agentId) {
    const suite = agentRegistry.ids.includes(agentId) ? agentRegistry.get(agentId).evalSuite : "none";
    // #163: the stub has no reports, so a draft agent ("specialist") keeps the conservative first-model-only rule.
    const allowed = suite === "none" || suite === "specialist" ? configured.slice(0, 1) : configured;
    return allowed.filter(usable).map((model) => ({ ...model }));
  }
  return {
    calls,
    candidates,
    async run(agentId, attempt) {
      for (const model of await candidates(agentId)) {
        calls.push({ agentId, ...model });
        try { return await attempt(model); }
        catch (error) { if (!FAILOVER.test(error?.failover ?? "")) throw error; }
      }
      throw new ProviderUnavailableError();
    },
    status() {
      const providers = [...new Set(configured.map((model) => model.provider))].map((provider) => (open.has(provider)
        ? { provider, state: "open", since: open.get(provider).since, reason: open.get(provider).reason }
        : { provider, state: "closed", since: null, reason: null }));
      return { providers, available: providers.some((provider) => provider.state !== "open") };
    },
    // Test controls.
    down(provider = null, reason = "provider_error") {
      for (const model of configured) if (provider === null || model.provider === provider) open.set(model.provider, { since: new Date(now()).toISOString(), reason });
    },
    up(provider = null) {
      for (const model of configured) if (provider === null || model.provider === provider) open.delete(model.provider);
    },
  };
}
