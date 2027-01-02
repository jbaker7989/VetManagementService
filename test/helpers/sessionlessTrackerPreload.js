// E2E fixture: intercept only the audit import of the running server. The real audit, stdout and HTTP remain in use.
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { createAudit as realCreateAudit } from "../../lib/audit.js";
import { runDiagnosticPhase } from "./sessionlessTracker.js";

export { auditTrackerSettings } from "../../lib/audit.js";

const server = new URL("../../server.js", import.meta.url);
if (process.env.NODE_ENV === "test" && typeof process.send === "function" && process.argv[1] === fileURLToPath(server)) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "./lib/audit.js" && context.parentURL === server.href) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

export function createAudit(options) {
  const audit = realCreateAudit({ ...options, now: () => 1000 });
  process.on("message", ({ phase }) => {
    if (phase !== "split" && phase !== "heavy") return;
    runDiagnosticPhase(audit, phase);
    // The parent observes the diagnostics and this marker on the same stream, in order.
    process.stdout.write(JSON.stringify({ trackerFixturePhase: phase }) + "\n");
  });
  return audit;
}
