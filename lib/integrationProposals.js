import { z } from "zod";
import { patientFields, visitFields } from "./schema.js";
import { redactPatient } from "./modelViews.js";
import { sanitize } from "./intake.js";

export const TOOL_PERMISSIONS = Object.freeze({
  list_patients: "read", find_patient: "read", list_visits: "read",
  bulk_intake: "upload", upsert_patient: "propose", upsert_visit: "propose",
});

export function mcpPermissions(raw) {
  const values = raw === undefined ? ["read", "upload", "propose"] : raw.split(",").map(s => s.trim());
  if (values.some(v => !["read", "upload", "propose"].includes(v))) {
    throw new Error("VET_MCP_PERMISSIONS must contain read, upload or propose");
  }
  return new Set(values);
}

const proposalSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("upsert_patient"), params: z.object(patientFields).strict() }).strict(),
  z.object({ tool: z.literal("upsert_visit"), params: z.object(visitFields).strict() }).strict(),
]);
export const parseIntegrationProposal = body => proposalSchema.parse(body);

const SENSITIVE_INTAKE_FIELDS = new Set(["isActive", "deathDate", "medications", "costs"]);
function hasSensitiveIntakeField(value) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, nested]) =>
    SENSITIVE_INTAKE_FIELDS.has(sanitize(key).split(".")[0]) || hasSensitiveIntakeField(nested));
}

// Check keys with intake's exact normalization before its schema can discard them.
// Walk raw nested values too, so colliding normalized keys cannot hide a sensitive key.
export function safeIntakeRows(records) {
  const allowed = [], needsProposal = [];
  records.forEach((record, index) => {
    const sensitive = hasSensitiveIntakeField(record);
    if (sensitive) needsProposal.push({ row: index + 1, errors: ["Needs a staff proposal for sensitive fields"] });
    else allowed.push({ record, row: index + 1 });
  });
  return { allowed, needsProposal };
}

// One bridge per web process, sharing its existing approval gate. Never a second decision path.
export function createIntegrationProposals({ approvals, sessions, workflow, now = Date.now,
  retentionMs = 10 * 60 * 1000, maxOutcomes = 1000 }) {
  const outcomes = new Map();
  const clientSessions = new Map();
  function prune() {
    for (const [id, item] of outcomes) if (item.until && item.until <= now()) outcomes.delete(id);
    for (const [clientId, sessionId] of clientSessions) {
      if (!sessions.has(sessionId, `machine:${clientId}`)) clientSessions.delete(clientId);
    }
  }
  return {
    async propose({ clientId, actor, tool, params }) {
      prune();
      if (outcomes.size >= maxOutcomes) throw Object.assign(new Error("Proposal capacity reached"), { status: 429 });
      const owner = `machine:${clientId}`;
      let sessionId = clientSessions.get(clientId);
      if (!sessionId || !sessions.touch(sessionId, owner)) {
        sessionId = sessions.issue(owner);
        clientSessions.set(clientId, sessionId);
      }
      const run = await workflow.startRun({ initiator: actor, source: "mcp" });
      let item;
      // Keep the machine session visible in listForStaff throughout the gate timeout.
      const keepAlive = setInterval(() => sessions.touch(sessionId, owner), 1000);
      keepAlive.unref?.();
      let finishRun = async outcome => {
        clearInterval(keepAlive);
        await workflow.endRun(run, { outcome }).catch(() => {});
      };
      return new Promise((resolve, reject) => {
        const completion = approvals.propose(sessionId, tool, params, "mcp", actor, {
          run, onRecorded({ id }) {
            item = { clientId, status: "pending", until: null };
            outcomes.set(id, item);
            resolve({ id });
          },
        });
        completion.then(async result => {
          if (!item) reject(Object.assign(new Error("Proposal not queued"), { status: result.code === "proposal_cap" ? 429 : 503 }));
          else {
            item.status = result.approved ? "approved"
              : result.code === "conflict" ? "conflict"
              : result.reason === "staff rejected it" ? "rejected"
              : result.reason === "staff did not respond before the approval timeout" ? "expired" : "failed";
            if (result.reason) item.reason = result.reason;
            if (result.record) item.record = tool === "upsert_patient" ? redactPatient(result.record) : result.record;
            item.until = now() + retentionMs;
          }
          await finishRun(result.approved ? "success" : "denied");
        }).catch(async () => {
          if (item) { item.status = "failed"; item.until = now() + retentionMs; }
          reject(Object.assign(new Error("Proposal could not be recorded"), { status: 503 }));
          await finishRun("failure");
        });
      });
    },
    get(id, clientId) {
      prune();
      const item = outcomes.get(id);
      if (!item || item.clientId !== clientId) return null;
      const { clientId: _owner, until: _until, ...result } = item;
      return result;
    },
  };
}

// A network error is always closed; response bodies and credentials never enter diagnostics.
export async function awaitIntegrationProposal({ url, token, tool, params, fetchImpl = fetch,
  timeoutMs = 5 * 60 * 1000 + 10000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  if (!url || !token) throw new Error("MCP approval API URL and machine credential are required");
  const base = approvalApiBase(url);
  const deadline = now() + timeoutMs;
  const request = async (route, body) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error("MCP approval API timed out; no direct write was attempted");
    try {
      const response = await fetchImpl(new URL(route, base), {
        method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(Math.min(10000, remaining)),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch { throw new Error("MCP approval API unavailable; no direct write was attempted"); }
  };
  const { id } = await request("/api/integrations/proposals", { tool, params });
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) throw new Error("Invalid MCP approval API response");
  let delay = 100;
  while (now() < deadline) {
    const result = await request(`/api/integrations/proposals/${id}`);
    if (["approved", "rejected", "expired", "failed", "conflict"].includes(result.status)) return result;
    if (result.status !== "pending") throw new Error("Invalid MCP approval API response");
    await sleep(Math.min(delay, Math.max(0, deadline - now())));
    delay = Math.min(2000, delay * 2);
  }
  throw new Error("MCP approval API timed out; no direct write was attempted");
}

function approvalApiBase(url) {
  let base;
  try {
    base = new URL(url);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error();
  } catch { throw new Error("Invalid MCP approval API URL"); }
  return base;
}

// The bearer token is opaque locally. Ask the authenticated server before starting any MCP run.
// Only stable integration/clinic IDs are returned; errors never interpolate credentials or responses.
export async function verifyMcpIdentity({ url, token, integrationId, clinicId, fetchImpl = fetch }) {
  if (!url || !token) throw new Error("MCP approval API URL and machine credential are required");
  const base = approvalApiBase(url);
  let integration;
  try {
    const response = await fetchImpl(new URL("/api/me", base), {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error();
    integration = (await response.json()).integration;
  } catch { throw new Error("MCP approval API identity unavailable"); }
  if (!integration || integration.id !== integrationId || integration.clinicId !== clinicId) {
    throw new Error("MCP approval API identity does not match configured integration");
  }
}
