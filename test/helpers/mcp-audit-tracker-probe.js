// Opt-in preload for the spawned MCP process. The test controls only the audit clock and session IDs.
import { registerHooks } from "node:module";
import { createAudit as createRealAudit } from "../../lib/audit.js";

export { auditTrackerSettings } from "../../lib/audit.js";

const mcpDirectory = new URL("../../agent-home/mcp/", import.meta.url).href;
if (process.env.NODE_ENV === "test" && process.send) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "../../lib/audit.js" && context.parentURL?.startsWith(mcpDirectory)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

export function createAudit(options) {
  let now = Date.UTC(2027, 0, 1);
  let session = 0;
  const audit = createRealAudit({ ...options, now: () => now });
  const { toolCall } = audit;
  // One stdio connection has one real session. Simulate several tracker keys behind the same MCP entry point.
  audit.toolCall = (entry) => toolCall({ ...entry, sessionId: `synthetic-${++session}` });
  process.on("message", ({ advanceMs = 0 }) => {
    now += advanceMs;
    process.send(audit.trackerStats());
  });
  return audit;
}
