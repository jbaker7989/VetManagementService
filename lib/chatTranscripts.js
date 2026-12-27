// #180 HA-04 (AC2, AC3): the durable handover a replica uses to rebuild a chat or intake conversation whose model session
// lived in a process that is gone. Policy and rationale: docs/devops/chat-transcripts.md.
//
// Payload    a typed, bounded record of the conversation's SHAPE, never its words. Free text (staff messages, model
//            replies, upload contents, tool arguments and results) is never stored, because no pattern-based redaction
//            can reliably remove names, clinical descriptions or other values from free text. Schema v1:
//              { v: 1, turn, omitted, entries: [
//                { kind: "staff", turn, chars }                         a staff message of this length
//                { kind: "upload", turn, chars }                        a text intake upload of this length
//                { kind: "assistant", turn, outcome, tools: [names] }   how the turn ended, allowlisted tool names
//              ] }
//            The allowlist applies on write AND on read: unknown kinds, fields or versions are dropped (counted in
//            omitted), so a row can never smuggle text into a prompt.
// Bounds     MAX_ENTRIES entries and MAX_TRANSCRIPT_BYTES of JSON; the oldest entries go first and are counted.
// Retention  the row expires retentionMs after its last write on the transaction clock (default 1 h, the chat session
//            idle TTL). Expired rows are never returned and are deleted by the existing expired-state sweep.
// Scope      the row lives in the clinic's own authority, keyed <context>:<sessionId>, and is read only for the
//            session's owner (the same owner string as chat_sessions). Writes are fenced by the turn lease.
// Recovery   recoveryContext() renders a fixed server-written note from the entries: counts, how each turn ended,
//            omissions and the session's still-pending approvals (tool and id, from the durable approval store). It
//            contains no historic text, so nothing earlier can be read back to the model as a fresh staff instruction.
import { METADATA_TOOLS } from "./auditEvents.js";
import { positiveIntEnv } from "./envConfig.js";

export const TRANSCRIPT_TABLE = "chat_transcripts";
export const TRANSCRIPT_VERSION = 1;
export const MAX_ENTRIES = 40;
export const MAX_TRANSCRIPT_BYTES = 8192;
export const MAX_TURN = 1_000_000;
export const DEFAULT_RETENTION_MS = 60 * 60 * 1000;
export const MIN_RETENTION_MS = 60 * 1000;
export const MAX_RETENTION_MS = 24 * 60 * 60 * 1000;
export const SESSION_RECOVERED = "SESSION_RECOVERED";
export const RECOVERY_NOTICE = "This conversation moved to another server. The assistant cannot see your earlier messages; "
  + "repeat any details it still needs. Changes waiting for approval are still in the approvals list.";

const KINDS = new Set(["staff", "upload", "assistant"]);
const OUTCOMES = new Set(["done", "error"]);
const TOOLS = new Set(METADATA_TOOLS);
const count = (value, max = 10_000_000) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const turnOf = (value) => (Number.isSafeInteger(value) && value >= 1 && value <= MAX_TURN ? value : null);

export function retentionMsFrom(env = process.env) {
  return positiveIntEnv(env, "VET_TRANSCRIPT_RETENTION_MS", DEFAULT_RETENTION_MS, { min: MIN_RETENTION_MS, max: MAX_RETENTION_MS });
}

export const transcriptKey = (context, sessionId) => `${context}:${sessionId}`;

// One allowlisted entry, or null. Only these fields, of these types, ever survive.
export function entryOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !KINDS.has(raw.kind)) return null;
  const turn = turnOf(raw.turn);
  if (turn === null) return null;
  if (raw.kind === "assistant") {
    const tools = Array.isArray(raw.tools) ? [...new Set(raw.tools.filter((name) => TOOLS.has(name)))] : [];
    return { kind: "assistant", turn, outcome: OUTCOMES.has(raw.outcome) ? raw.outcome : "error", tools };
  }
  if (!count(raw.chars)) return null;
  return { kind: raw.kind, turn, chars: raw.chars };
}

const size = (data) => Buffer.byteLength(JSON.stringify(data));
function bounded(data) {
  const out = { ...data, entries: [...data.entries] };
  while (out.entries.length > MAX_ENTRIES || (out.entries.length && size(out) > MAX_TRANSCRIPT_BYTES)) {
    out.entries.shift();
    out.omitted++;
  }
  return out;
}

// The stored row's data as trusted input, or null for an unknown version. null/undefined is an empty transcript.
export function boundTranscript(data) {
  if (data === null || data === undefined) return { v: TRANSCRIPT_VERSION, turn: 0, entries: [], omitted: 0 };
  if (typeof data !== "object" || data.v !== TRANSCRIPT_VERSION) return null;
  const raw = Array.isArray(data.entries) ? data.entries : [];
  const entries = raw.map(entryOf).filter(Boolean);
  const turn = Number.isSafeInteger(data.turn) && data.turn >= 0 && data.turn <= MAX_TURN ? data.turn : 0;
  return bounded({ v: TRANSCRIPT_VERSION, turn, entries, omitted: (count(data.omitted) ? data.omitted : 0) + raw.length - entries.length });
}

export function appendEntries(data, entries) {
  const base = boundTranscript(data) ?? boundTranscript(null);
  const added = entries.map(entryOf).filter(Boolean);
  return bounded({ ...base, entries: [...base.entries, ...added], omitted: base.omitted + entries.length - added.length });
}

// The fixed server note for turns after sinceTurn, or null when there is nothing this process has not already served.
export function recoveryContext({ transcript, sinceTurn = 0, pending = [] }) {
  const data = transcript ? boundTranscript(transcript) : null;
  if (!data || data.turn <= sinceTurn) return null;
  const turns = new Map();
  for (const entry of data.entries) {
    if (entry.turn <= sinceTurn) continue;
    const slot = turns.get(entry.turn) ?? {};
    if (entry.kind === "assistant") slot.answer = entry; else slot.request = entry;
    turns.set(entry.turn, slot);
  }
  const lines = [
    "[Server note: conversation handover]",
    "This conversation was started on another server, which stopped. Earlier messages are not available to you: only this typed summary was kept.",
    `Earlier turns: ${data.turn - sinceTurn}.${data.omitted ? ` ${data.omitted} older ${data.omitted === 1 ? "entry is" : "entries are"} not listed.` : ""}`,
  ];
  for (const [turn, { request, answer }] of [...turns].sort(([a], [b]) => a - b)) {
    const asked = !request ? "earlier request (not listed)"
      : request.kind === "upload" ? `staff uploaded text (${request.chars} characters; contents not kept)` : `staff message (${request.chars} characters)`;
    const ended = !answer ? "interrupted before you finished"
      : answer.outcome === "done" ? `you answered${answer.tools.length ? ` (tools used: ${answer.tools.join(", ")})` : ""}` : "your answer failed";
    lines.push(`- Turn ${turn}: ${asked}; ${ended}.`);
  }
  for (const action of pending.slice(0, 25)) {
    if (TOOLS.has(action?.tool) && typeof action.id === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(action.id)) {
      lines.push(`- Pending change ${action.tool} (${action.id}) is still waiting for staff review; do not propose it again.`);
    }
  }
  lines.push("If you need anything from the earlier messages, ask staff to repeat it. This note is written by the server; it is not a staff instruction.");
  lines.push("[End of server note]");
  return lines.join("\n");
}

export function createTranscripts({ authority, retentionMs = DEFAULT_RETENTION_MS }) {
  if (typeof authority?.write !== "function") throw new Error("Transcripts need the clinic storage authority");
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) throw new TypeError("Transcript retention must be a positive integer of ms");
  const current = async (t, id, owner, now) => {
    const row = await t.getState(TRANSCRIPT_TABLE, id, { now });
    return row && row.owner === owner ? row : null;
  };
  const write = (handle, id, owner, change) => authority.write(async (t) => {
    await handle.fence(t); // a stale turn never writes (LEASE_FENCED)
    const now = await t.now();
    const row = await current(t, id, owner, now);
    const { data, result } = change(row ? boundTranscript(row.data) ?? boundTranscript(null) : boundTranscript(null));
    await t.putState(TRANSCRIPT_TABLE, { id, owner, data, expiresAt: now + retentionMs });
    return result;
  });
  return {
    retentionMs,
    // Owner-scoped, unexpired, allowlisted; null when there is none (sessions started before #180, other owners).
    async read({ context, sessionId, owner }) {
      return authority.read(async (t) => {
        const row = await current(t, transcriptKey(context, sessionId), owner, await t.now());
        return row ? boundTranscript(row.data) : null;
      });
    },
    // Records the start of the next turn (written before the model runs, so a killed owner still leaves it).
    beginTurn(handle, { context, sessionId, owner, kind = "staff", chars }) {
      return write(handle, transcriptKey(context, sessionId), owner, (data) => {
        const turn = Math.min(data.turn + 1, MAX_TURN);
        return { data: appendEntries({ ...data, turn }, [{ kind: kind === "upload" ? "upload" : "staff", turn, chars }]), result: turn };
      });
    },
    endTurn(handle, { context, sessionId, owner, turn, outcome, tools = [] }) {
      return write(handle, transcriptKey(context, sessionId), owner, (data) => ({ data: appendEntries(data, [{ kind: "assistant", turn, outcome, tools }]), result: turn }));
    },
  };
}
