import { z } from "zod";
import { patientFields, visitFields } from "./schema.js";
import { redactPatient } from "./modelViews.js";
import { sanitize } from "./intake.js";
import { createMemoryState } from "./durableState.js";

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

const NEEDS_PROPOSAL = "Needs a staff proposal for sensitive fields";
const SENSITIVE_INTAKE_FIELDS =new Set(["isActive", "deathDate", "medications", "costs"]);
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
    if (sensitive) needsProposal.push({ row: index + 1, errors: [NEEDS_PROPOSAL] });
    else allowed.push({ record, row: index + 1 });
  });
  return { allowed, needsProposal };
}

// #208 follow-up, consistent with #88's high-risk bulk fields: on an EXISTING patient, a changed weight (it drives Rx
// dosing) or owner phone, email or address needs a staff proposal too. A new patient may supply them. The comparison
// uses the planned record, which is what commitIntake writes: intake has already normalised and validated it, so
// disguised or colliding raw keys resolve to the value that would be saved. Unset, null and "" all mean "no value".
const SENSITIVE_UPDATE_OWNER_FIELDS = Object.freeze(["phone", "email", "address"]);
const noValue = (value) => (value === undefined || value === null || value === "" ? null : value);
export function changedSensitiveUpdateFields(record, existing) {
  if (!existing || !record) return [];
  const changed = [];
  if (Object.hasOwn(record, "weightKg") && noValue(record.weightKg) !== noValue(existing.weightKg)) changed.push("weightKg");
  const owner = record.owner && typeof record.owner === "object" ? record.owner : {};
  for (const field of SENSITIVE_UPDATE_OWNER_FIELDS) {
    if (Object.hasOwn(owner, field) && owner[field] !== undefined && noValue(owner[field]) !== noValue(existing.owner?.[field])) {
      changed.push(`owner.${field}`);
    }
  }
  return changed;
}

// Moves planned updates that change a sensitive field (against the current record) to `rejected`. Value-free.
export async function holdSensitiveUpdates(store, { items, rejected }) {
  const kept = [], held = [];
  for (const item of items) {
    const existing = item.action === "updated" ? await store.findPatient({ id: item.record.id }) : null;
    if (changedSensitiveUpdateFields(item.record, existing).length) held.push({ row: item.row, errors: [NEEDS_PROPOSAL] });
    else kept.push(item);
  }
  return { items: kept, rejected: [...rejected, ...held] };
}

// One bridge per web process, sharing its existing approval gate. Never a second decision path.
// #139: outcomes live in the durable state's proposal_outcomes table (owner = the machine client), so a client can
// poll on any replica and after a restart. The gate's settlement listener writes the final outcome in whichever
// process settles the proposal, including one that never saw it proposed.
const OUTCOMES = "proposal_outcomes";
const statusOf = (terminal) => (["approved", "rejected", "expired"].includes(terminal) ? terminal : "failed");

export function createIntegrationProposals({ approvals, sessions, workflow, now = Date.now,
  retentionMs = 10 * 60 * 1000, maxOutcomes = 1000, state }) {
  state ??= createMemoryState({ now });
  const clientSessions = new Map(); // clientId -> machine session id, a per-process cache only
  // A pending outcome lives as long as its proposal can (a gate without a known timeout: one day), then the retention.
  const pendingTtl = () => now() + (approvals.timeoutMs ?? 24 * 60 * 60 * 1000) + retentionMs;
  const settle = async (id, status, result) => {
    const row = await state.get(OUTCOMES, id);
    if (!row) return;
    const outcome = { status };
    if (result?.reason) outcome.reason = result.reason;
    if (result?.record) outcome.record = row.data.tool === "upsert_patient" ? redactPatient(result.record) : result.record;
    await state.put(OUTCOMES, { id, owner: row.owner, data: { ...outcome, tool: row.data.tool }, expiresAt: now() + retentionMs });
  };
  const listens = typeof approvals.onSettled === "function";
  // #34: a conflict ends the workflow as "failed" (closed vocabulary) but is its own MCP status; read it from the result.
  if (listens) approvals.onSettled((id, { terminal, result }) => settle(id, result?.code === "conflict" ? "conflict" : statusOf(terminal), result));
  // Gates without a settlement listener (test doubles): the outcome follows the agent-side result, as before #139.
  const statusFromResult = (result) => (result.approved ? "approved"
    // #34: a stale proposal is its own MCP status, not a generic failure.
    : result.code === "conflict" ? "conflict"
    : result.reason === "staff rejected it" ? "rejected"
    : result.reason === "staff did not respond before the approval timeout" ? "expired" : "failed");
  return {
    async propose({ clientId, actor, tool, params }) {
      if (await state.count(OUTCOMES) >= maxOutcomes) throw Object.assign(new Error("Proposal capacity reached"), { status: 429 });
      const owner = `machine:${clientId}`;
      let sessionId = clientSessions.get(clientId);
      if (!sessionId || !await sessions.touch(sessionId, owner)) {
        sessionId = await sessions.issue(owner);
        clientSessions.set(clientId, sessionId);
      }
      const run = await workflow.startRun({ initiator: actor, source: "mcp" });
      let queued = false;
      let completionId;
      // Keep the machine session visible in listForStaff throughout the gate timeout.
      const keepAlive = setInterval(() => { sessions.touch(sessionId, owner).catch(() => {}); }, 1000);
      keepAlive.unref?.();
      const finishRun = async (outcome) => {
        clearInterval(keepAlive);
        await workflow.endRun(run, { outcome }).catch(() => {});
      };
      return new Promise((resolve, reject) => {
        const completion = approvals.propose(sessionId, tool, params, "mcp", actor, {
          // The pending outcome is stored before the proposal becomes decidable (the gate awaits this).
          async onRecorded({ id }) {
            await state.put(OUTCOMES, { id, owner: clientId, data: { status: "pending", tool }, expiresAt: pendingTtl() });
            queued = true;
            completionId = id;
            resolve({ id });
          },
        });
        completion.then(async (result) => {
          if (!queued) reject(Object.assign(new Error("Proposal not queued"), { status: result.code === "proposal_cap" ? 429 : 503 }));
          // A shutdown released the agent side only; the proposal and its run stay open for the next decision.
          if (result.released) return clearInterval(keepAlive);
          if (queued && !listens) await settle(completionId, statusFromResult(result), result).catch(() => {});
          await finishRun(result.approved ? "success" : "denied");
        }).catch(async () => {
          if (queued) await state.update(OUTCOMES, completionId, { status: "failed", tool }).catch(() => {});
          reject(Object.assign(new Error("Proposal could not be recorded"), { status: 503 }));
          await finishRun("failure");
        });
      });
    },
    async get(id, clientId) {
      if (typeof id !== "string") return null;
      const row = await state.get(OUTCOMES, id);
      if (!row || row.owner !== clientId) return null;
      const { tool: _tool, ...result } = row.data;
      return result;
    },
  };
}

// A network error is always closed; response bodies and credentials never enter diagnostics.
export async function awaitIntegrationProposal({ url, token, tool, params, fetchImpl = fetch,
  timeoutMs = 5 * 60 * 1000 + 10000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  if (!url || !token) throw Object.assign(new Error("MCP approval API URL and machine credential are required"), { expose: true });
  const base = approvalApiBase(url);
  const deadline = now() + timeoutMs;
  const request = async (route, body) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw Object.assign(new Error("MCP approval API timed out; no direct write was attempted"), { expose: true });
    try {
      const response = await fetchImpl(new URL(route, base), {
        method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(Math.min(10000, remaining)),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch { throw Object.assign(new Error("MCP approval API unavailable; no direct write was attempted"), { expose: true }); }
  };
  const { id } = await request("/api/integrations/proposals", { tool, params });
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) throw Object.assign(new Error("Invalid MCP approval API response"), { expose: true });
  let delay = 100;
  while (now() < deadline) {
    const result = await request(`/api/integrations/proposals/${id}`);
    if (["approved", "rejected", "expired", "failed", "conflict"].includes(result.status)) return result;
    if (result.status !== "pending") throw Object.assign(new Error("Invalid MCP approval API response"), { expose: true });
    await sleep(Math.min(delay, Math.max(0, deadline - now())));
    delay = Math.min(2000, delay * 2);
  }
  throw Object.assign(new Error("MCP approval API timed out; no direct write was attempted"), { expose: true });
}

function approvalApiBase(url) {
  let base;
  try {
    base = new URL(url);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error();
  } catch { throw Object.assign(new Error("Invalid MCP approval API URL"), { expose: true }); }
  return base;
}

// The bearer token is opaque locally. Ask the authenticated server before starting any MCP run.
// Only stable integration/clinic IDs are returned; errors never interpolate credentials or responses.
export async function verifyMcpIdentity({ url, token, integrationId, clinicId, fetchImpl = fetch }) {
  if (!url || !token) throw Object.assign(new Error("MCP approval API URL and machine credential are required"), { expose: true });
  const base = approvalApiBase(url);
  let integration;
  try {
    const response = await fetchImpl(new URL("/api/me", base), {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error();
    integration = (await response.json()).integration;
  } catch { throw Object.assign(new Error("MCP approval API identity unavailable"), { expose: true }); }
  if (!integration || integration.id !== integrationId || integration.clinicId !== clinicId) {
    throw Object.assign(new Error("MCP approval API identity does not match configured integration"), { expose: true });
  }
}
