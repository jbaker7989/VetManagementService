import { createHash } from "node:crypto";
import { findInstructionLike } from "./injectionDetector.js";
import { positiveIntEnv } from "./envConfig.js";

// One JSON line per tool call, plus level "alert" lines for anomalies. Lines go
// to stdout; retention and rotation are the operator's concern (see README).
//
// #245: this is an operational log, routed to the service log collector, so it never carries record values. Every
// entry is built from an explicit allowlist (EVENT_FIELDS): a field that is not reviewed for its event is dropped,
// object values other than the projected actor are dropped, and tool calls are reduced to tool identity, reviewed
// argument field NAMES and counts. Argument values (names, contact data, clinical text, ids, filenames, anything
// nested) are never logged; the durable workflow audit (lib/workflowAudit.js) records typed scope behind its
// authorization.

const READ_TOOLS = ["list_patients", "find_patient", "list_visits"];
const MUTATION_TOOLS = ["upsert_patient", "upsert_visit"];

const PATIENT_FIELDS = ["id", "name", "species", "breed", "allergies", "currentMedications", "supplements", "pregnancyLactation",
  "environment", "weightDateCorrection", "sex", "neutered", "dateOfBirth", "approximateAge", "weightKg",
  "distinguishingCharacteristics", "owner", "isActive", "deathDate"];
const VISIT_FIELDS = ["id", "patientId", "intakeType", "scheduledAt", "checkedInAt", "assignedVeterinarian", "reasonForVisit",
  "diagnosis", "status", "treatmentLog", "medications", "costs", "followUp"];

// Reviewed argument field names per tool (chat, intake, rx and MCP). Only these NAMES may appear in a tool_call line,
// and only top-level. test/operational-log-unit.test.js compares this table with the live tool schemas, so a new tool
// or field fails the suite until someone reviews it here. Adding a name never logs its value.
export const REVIEWED_TOOL_FIELDS = Object.freeze(Object.fromEntries(Object.entries({
  list_patients: [],
  find_patient: ["id", "name", "ownerName"],
  upsert_patient: PATIENT_FIELDS,
  list_visits: ["patientId"],
  upsert_visit: VISIT_FIELDS,
  search_approved_drugs: ["query", "species"],
  get_approved_drug: ["cfr"],
  bulk_intake: ["filename", "content"],
}).map(([tool, fields]) => [tool, Object.freeze([...fields])])));

export const UNREVIEWED_TOOL = "unreviewed_tool";

// The fields each event may carry, besides ts, level and event. Anything else a caller passes is dropped.
const EVENT_FIELDS = Object.freeze({
  api_activity: ["action", "outcome", "actor", "source", "recordId"],
  system_activity: ["action", "outcome", "actor"],
  tool_call: ["tool", "fields", "fieldCount", "unreviewedFieldCount", "argsUnreadable", "sessionId", "ip", "source", "actor"],
  bulk_reads: ["sessionId", "ip", "source", "actor", "threshold", "windowMs"],
  repeated_mutation_proposals: ["sessionId", "ip", "source", "actor", "threshold", "windowMs"],
  approval_rejected: ["sessionId", "ip", "actionId", "actor"],
  injection_phrase: ["patterns", "sessionId", "ip", "source", "actor"],
});
const ACTOR_FIELDS = ["type", "id", "clinicId", "role"];

function projectActor(actor) {
  if (!actor || typeof actor !== "object") return undefined;
  const out = {};
  for (const key of ACTOR_FIELDS) {
    if (Object.hasOwn(actor, key) && (typeof actor[key] === "string" || actor[key] === null)) out[key] = actor[key];
  }
  if (Array.isArray(actor.scopes)) out.scopes = actor.scopes.filter((scope) => typeof scope === "string");
  return out;
}

// Scalars pass; arrays keep their strings; the actor is projected; any other object is dropped.
function safeValue(key, value) {
  if (key === "actor") return projectActor(value);
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string");
  return undefined;
}

function allowlisted(event, fields) {
  const out = {};
  for (const key of EVENT_FIELDS[event] ?? []) {
    const value = Object.hasOwn(fields, key) ? safeValue(key, fields[key]) : undefined;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// Tool identity, reviewed top-level field names and counts; never a value. Never throws: arguments come from a model
// or an MCP client and may be any shape, including proxies that throw.
export function toolCallMetadata(tool, args) {
  const reviewed = typeof tool === "string" && Object.hasOwn(REVIEWED_TOOL_FIELDS, tool) ? REVIEWED_TOOL_FIELDS[tool] : null;
  const name = reviewed ? tool : UNREVIEWED_TOOL;
  let keys;
  try {
    keys = args !== null && typeof args === "object" && !Array.isArray(args) ? Object.keys(args) : [];
  } catch {
    return { tool: name, fields: [], fieldCount: 0, unreviewedFieldCount: 0, argsUnreadable: true };
  }
  const fields = reviewed ? keys.filter((key) => reviewed.includes(key)).sort() : [];
  return { tool: name, fields, fieldCount: keys.length, unreviewedFieldCount: keys.length - fields.length };
}

// Each tool kind holds at most maxTrackedKeys windows of at most threshold + 1 stamps each.
// One tool call visits at most sweepBatch windows for expiry plus one cap eviction.
export const AUDIT_TRACKER_DEFAULTS = Object.freeze({ windowMs: 60 * 1000, maxTrackedKeys: 10_000, sweepBatch: 32 });

// start()'s tracker settings: strict integers (lib/envConfig.js), so an invalid value stops startup.
export function auditTrackerSettings(env = process.env) {
  return {
    windowMs: positiveIntEnv(env, "VET_AUDIT_WINDOW_MS", AUDIT_TRACKER_DEFAULTS.windowMs, { min: 100, max: 24 * 60 * 60 * 1000 }),
    maxTrackedKeys: positiveIntEnv(env, "VET_AUDIT_TRACKER_MAX_KEYS", AUDIT_TRACKER_DEFAULTS.maxTrackedKeys, { min: 1, max: 1_000_000 }),
  };
}

function windowIdentity({ sessionId, source, actor }) {
  if (typeof sessionId === "string" && sessionId.length > 0) return `session:${sessionId}`;
  const sourceId = typeof source === "string" && source.length > 0 ? source : null;
  const id = actor && typeof actor === "object" && Object.hasOwn(actor, "id") ? actor.id : null;
  const actorId = typeof id === "string" && id.length > 0 ? id : null;
  if (sourceId === null && actorId === null) return "anonymous";
  // Serialize the pair unambiguously and retain a fixed-size key, even for long identifiers.
  const digest = createHash("sha256").update(JSON.stringify([sourceId, actorId])).digest("hex");
  return `caller:${digest}`;
}

export function createAudit({
  sink = (entry) => console.log(JSON.stringify(entry)),
  now = Date.now,
  windowMs = AUDIT_TRACKER_DEFAULTS.windowMs,
  bulkReadThreshold = 20,
  mutationThreshold = 5,
  maxTrackedKeys = AUDIT_TRACKER_DEFAULTS.maxTrackedKeys,
  sweepBatch = AUDIT_TRACKER_DEFAULTS.sweepBatch,
} = {}) {
  for (const [name, value] of Object.entries({ maxTrackedKeys, sweepBatch })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`createAudit: ${name} must be a positive integer`);
  }
  const windows = () => ({ recent: new Map(), alerted: new Set() });
  // Each kind orders its windows by last touch and indexes alerting windows by last alert.
  const trackers = { read: windows(), mutation: windows() };
  let firstSweepKind = "read";
  const evictions = { expired: 0, capacity: 0 };
  let maxVisitedPerCall = 0;

  const log = (level, event, fields) => sink({ ts: new Date(now()).toISOString(), level, event, ...allowlisted(event, fields) });

  // A key expires once its newest stamp is windowMs old: the same boundary as counting (a stamp exactly windowMs old
  // is outside the window). A stamp from a clock that went backwards has a negative age and stays live.
  const expired = (stamps, at) => !(at - stamps.at(-1) < windowMs);

  function evict(tracker, key, reason) {
    tracker.recent.delete(key);
    tracker.alerted.delete(key);
    evictions[reason] += 1;
  }

  // Oldest-touched windows expire first when the clock advances normally.
  function sweepKind(tracker, at, budget) {
    if (budget === 0) return 0;
    let visited = 0;
    for (const [key, stamps] of tracker.recent) {
      visited += 1;
      if (!expired(stamps, at)) break;
      evict(tracker, key, "expired");
      if (visited === budget) break;
    }
    return visited;
  }

  const otherKind = (kind) => kind === "read" ? "mutation" : "read";

  function sweep(at, first) {
    const visited = sweepKind(trackers[first], at, sweepBatch);
    return visited + sweepKind(trackers[otherKind(first)], at, sweepBatch - visited);
  }

  function countRecent(kind, threshold, caller) {
    const at = now();
    const key = `${kind}:${windowIdentity(caller)}`;
    const tracker = trackers[kind];
    const { recent, alerted } = tracker;
    const previous = recent.get(key);
    recent.delete(key);
    let visited = sweep(at, kind);
    const stamps = previous?.filter((t) => at - t < windowMs) ?? [];
    if (stamps.length === 0) alerted.delete(key);
    stamps.push(at);
    // Only the newest threshold + 1 stamps can decide `count > threshold`; older ones change nothing.
    if (stamps.length > threshold + 1) stamps.splice(0, stamps.length - threshold - 1);
    if (recent.size >= maxTrackedKeys) {
      // Only insertion of a new key can reach capacity here, so the touched key cannot be the victim.
      const victim = alerted.values().next().value ?? recent.keys().next().value;
      evict(tracker, victim, "capacity");
      visited += 1;
    }
    recent.set(key, stamps);
    if (stamps.length > threshold) {
      alerted.delete(key);
      alerted.add(key);
    }
    maxVisitedPerCall = Math.max(maxVisitedPerCall, visited);
    return stamps.length;
  }

  return {
    activity({ action, outcome = "success", actor, source, recordId }) {
      if (typeof action !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(action) ||
        !["success", "denied", "failure"].includes(outcome)) return;
      log(outcome === "denied" ? "alert" : "info", "api_activity", {
        action, outcome, actor, ...(source ? { source } : {}), ...(recordId ? { recordId } : {}),
      });
    },

    systemEvent({ action, outcome, actor }) {
      if (typeof action !== "string" || typeof outcome !== "string") return;
      log("info", "system_activity", { action, outcome, actor });
    },

    toolCall({ tool, args, sessionId, ip, source, actor }) {
      const caller = { sessionId, ip, source, actor };
      log("info", "tool_call", { ...toolCallMetadata(tool, args), ...caller });
      if (READ_TOOLS.includes(tool) && countRecent("read", bulkReadThreshold, caller) > bulkReadThreshold) {
        log("alert", "bulk_reads", { ...caller, threshold: bulkReadThreshold, windowMs });
      }
      if (MUTATION_TOOLS.includes(tool) && countRecent("mutation", mutationThreshold, caller) > mutationThreshold) {
        log("alert", "repeated_mutation_proposals", { ...caller, threshold: mutationThreshold, windowMs });
      }
    },

    approvalRejected({ sessionId, ip, actionId, actor }) {
      log("alert", "approval_rejected", { sessionId, ip, actionId, actor });
    },

    // Aggregate both kinds for the metrics scrape. Counts only, never a session id.
    trackerStats() {
      let keys = 0;
      let stamps = 0;
      for (const { recent } of Object.values(trackers)) {
        keys += recent.size;
        for (const list of recent.values()) stamps += list.length;
      }
      return { keys, stamps, maxTrackedKeys, sweepBatch, evictions: { ...evictions }, maxVisitedPerCall };
    },

    // #249: one bounded sweep (at most sweepBatch keys), run by each metrics scrape so a quiet process still drains.
    sweepTracker() {
      const first = firstSweepKind;
      firstSweepKind = otherKind(first);
      return sweep(now(), first);
    },

    // Logs which patterns matched, never the text itself.
    screenText({ text, sessionId, ip, source, actor }) {
      const patterns = findInstructionLike(text);
      if (patterns.length) log("alert", "injection_phrase", { patterns, sessionId, ip, source, actor });
    },
  };
}
