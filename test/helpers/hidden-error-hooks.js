import { registerHooks } from "node:module";

// Only the two service entry points see the replacements. Dependencies of the replacements use real modules.
const web = new URL("./hidden-error-web-adapter.js", import.meta.url).href;
const mcp = new URL("./hidden-error-mcp-adapter.js", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./lib/agentSession.js" && context.parentURL?.endsWith("/server.js")) {
      return { url: web, shortCircuit: true };
    }
    if (specifier === "../../lib/integrationProposals.js" && context.parentURL?.endsWith("/agent-home/mcp/server.js")) {
      return { url: mcp, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
