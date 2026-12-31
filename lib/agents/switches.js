// #58 MA-16: per-clinic agent states (off, on, paused) and the environment kill switch. Pure decisions only; the store
// persists the state and applies switchPatch to open jobs in the same transaction as the change (lib/store.js).
//   off     new events are kept as skipped; queued, deferred and held work is cancelled
//   paused  new events and queued or deferred work are held, not run; switching back on makes them due again, but
//           never earlier than they already were: a resume does not end a retry backoff or outage re-check (only an
//           explicit staff Re-run does, #57 #258)
//   on      events queue and run
// A run that has already started is never cancelled: it finishes and its draft is marked as from a disabled agent.
export const AGENT_STATES = Object.freeze(["off", "on", "paused"]);
// Why an admin changed a switch. A closed list: the permanent audit log never holds free text (lib/auditEvents.js).
export const SWITCH_REASONS = Object.freeze(["incident", "maintenance", "evaluation", "clinic_request", "testing", "other"]);
export const DISABLED_NOTE = "from a disabled agent";

const problem = (status, message) => Object.assign(new Error(message), { status, expose: true });

// A missing or unrecognised stored value is off: an agent is never on by accident.
export const readAgentState = (raw) => (AGENT_STATES.includes(raw) ? raw : "off");

export function validateSwitchChange(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "state" && key !== "reason")) {
    throw problem(400, "state and reason are required");
  }
  if (!AGENT_STATES.includes(body.state)) throw problem(400, `state must be one of ${AGENT_STATES.join(", ")}`);
  if (!SWITCH_REASONS.includes(body.reason)) throw problem(400, `reason must be one of ${SWITCH_REASONS.join(", ")}`);
  return { state: body.state, reason: body.reason };
}

// The kill switch is on only for exactly "true". Any value other than "true", "false" or unset stops startup, so a
// typo can neither silently stop agents nor silently leave them running.
export function agentKillSwitch(env = process.env) {
  const raw = env.VET_AGENTS_KILL_SWITCH;
  if (raw === undefined || raw === "" || raw === "false") return false;
  if (raw === "true") return true;
  throw new Error(`VET_AGENTS_KILL_SWITCH must be "true" or "false", got "${String(raw).slice(0, 40)}"`);
}

// The state that admission follows. The kill switch beats every clinic setting.
export function effectiveAgentState(clinicState, { killSwitch = false } = {}) {
  if (killSwitch) return { state: "off", cause: "kill_switch" };
  const state = readAgentState(clinicState);
  return { state, cause: state === "on" ? null : "clinic" };
}

// Where a new event's job goes. owner null means the visit (a finished job), as for every terminal job row.
export function enqueueStatus({ state, cause }) {
  if (state === "on") return { owner: "open", status: "queued" };
  if (state === "paused") return { owner: "open", status: "held" };
  return { owner: null, status: "skipped", reason: cause === "kill_switch" ? "kill_switch" : "agent_off" };
}

// What a switch to `state` at transaction time `at` does to one existing job, or null to leave it as it is.
// Running jobs are in flight and are never touched here.
export function switchPatch(job, state, at) {
  const waiting = job.status === "queued" || job.status === "deferred";
  if (state === "off" && (waiting || job.status === "held")) return { owner: job.visitId, data: { ...job, status: "skipped", reason: "agent_off" } };
  if (state === "paused" && waiting) return { owner: "open", data: { ...job, status: "held", heldFrom: job.status } };
  if (state === "on" && job.status === "held") {
    const { heldFrom, ...rest } = job;
    return { owner: "open", data: { ...rest, status: heldFrom === "deferred" ? "deferred" : "queued", nextAt: Math.max(job.nextAt ?? at, at) } };
  }
  return null;
}

// The API's answer for any disabled agent (I4).
export const AGENT_DISABLED = (agentId, state) => ({ status: 409, body: { error: "agent disabled", code: "agent_disabled", agentId, state } });
export const agentDisabledError = (agentId, state) => Object.assign(new Error("agent disabled"), { status: 409, expose: true, code: "agent_disabled", agentId, state });
