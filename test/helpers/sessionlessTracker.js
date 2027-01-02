export const firstCaller = { source: "mcp", actor: { type: "integration", id: "synthetic-300-bridge", name: "Synthetic bridge display name" } };
export const secondCaller = { source: "job", actor: { type: "system", id: "synthetic-300-job", name: "Synthetic job display name" } };
export const sessionId = "synthetic-300-session";
export const args = { name: "Synthetic 300 record name" };

export function read(audit, caller, repeats = 1) {
  for (let i = 0; i < repeats; i++) audit.toolCall({ tool: "find_patient", args, ...caller });
}

export function runDiagnosticPhase(audit, phase) {
  if (phase === "split") {
    read(audit, firstCaller, 10);
    read(audit, secondCaller, 11);
  } else if (phase === "heavy") {
    read(audit, firstCaller, 11);
    read(audit, { ...secondCaller, sessionId });
  }
}
