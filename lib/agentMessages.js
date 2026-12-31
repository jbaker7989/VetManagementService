// Permanent agent-to-agent message log. Every message one agent sends another (the clinic agent's request to
// the Rx recommendation agent, and the Rx agent's answer or failure) is stored in full in the clinic's storage
// authority (agent_messages table, append-only at the database level) in the SAME transaction as an
// "agent.message" audit event. Rows are hash-chained: each hash covers the previous row's hash and the
// canonical message, so verifyAgentMessageChain detects any edited, reordered or removed row.
// #56 MA-14: a row may name its hop: depth (1 = a route or worker called an agent, 2 = that agent called another) and
// parentMessageId (the calling hop's request row; for a response/validation/error row, its own hop's request row).
// Both are hashed when present. Rows written before #56 have neither, and their stored hashes are unchanged.

import crypto from "node:crypto";
import { METADATA_PARTICIPANTS, METADATA_MESSAGE_KINDS, isToken, normalizeActor, stableStringify } from "./auditEvents.js";

export const AGENT_MESSAGE_ACTION = "agent.message";
export const MAX_AGENT_MESSAGE_CHARS = 64_000;
export const GENESIS_HASH = "0".repeat(64);
export const MAX_MESSAGE_DEPTH = 2;
export const AGENT_HOP_COLUMNS = Object.freeze(["parent_message_id", "depth"]);

export class AgentMessageError extends Error {
  constructor(message) {
    super(message);
    this.name = "AgentMessageError";
    this.code = "AGENT_MESSAGE_INVALID";
  }
}

const fail = (message) => { throw new AgentMessageError(message); };

// Validates caller input. The server assigns messageId, createdAt, eventId and the hashes.
export function validateAgentMessage(input) {
  if (!input || typeof input !== "object") fail("Invalid agent message");
  const { conversationId, runId, fromAgent, toAgent, kind, content, initiator, parentMessageId = null, depth = null } = input;
  if (!isToken(conversationId)) fail("Invalid agent message conversation");
  if (runId !== undefined && runId !== null && !isToken(runId)) fail("Invalid agent message run");
  if (!METADATA_PARTICIPANTS.includes(fromAgent) || !METADATA_PARTICIPANTS.includes(toAgent) || fromAgent === toAgent) fail("Invalid agent message route");
  if (!METADATA_MESSAGE_KINDS.includes(kind)) fail("Invalid agent message kind");
  if (typeof content !== "string" || (content.length === 0 && kind !== "response")) fail("Agent message content is required");
  if (content.length > MAX_AGENT_MESSAGE_CHARS) fail(`Agent message exceeds ${MAX_AGENT_MESSAGE_CHARS} characters`);
  // A hop is depth 1 or 2. Only a depth-1 request can lack a parent (the route or worker started it).
  if (depth !== null && (!Number.isInteger(depth) || depth < 1 || depth > MAX_MESSAGE_DEPTH)) fail("Invalid agent message hop depth");
  if (parentMessageId !== null && (!isToken(parentMessageId) || depth === null)) fail("Invalid agent message hop parent");
  if (depth !== null && parentMessageId === null && !(depth === 1 && kind === "request")) fail("Invalid agent message hop parent");
  return { conversationId, runId: runId ?? null, fromAgent, toAgent, kind, content, initiator: normalizeActor(initiator, "initiator"), parentMessageId, depth };
}

// #56: hop fields from stored columns. They appear on a row only when set (like the hash), so rows written before #56
// read back exactly as they did.
export const agentHop = (row) => (row.parent_message_id == null && row.depth == null ? {}
  : { parentMessageId: row.parent_message_id ?? null, depth: row.depth == null ? null : Number(row.depth) });

// The fields the hash covers, in a stable order. seq is excluded (assigned on insert) but order is still
// protected because each hash includes the previous one.
export function canonicalAgentMessage(row) {
  const { messageId, conversationId, runId, fromAgent, toAgent, kind, content, initiator, createdAt, eventId } = row;
  const parentMessageId = row.parentMessageId ?? null;
  const depth = row.depth ?? null;
  // #56: hop fields join the hashed message only when set, so every pre-#56 row keeps its stored hash.
  const hop = parentMessageId === null && depth === null ? {} : { parentMessageId, depth };
  return stableStringify({ messageId, conversationId, runId: runId ?? null, fromAgent, toAgent, kind, content, initiator, createdAt, eventId, ...hop });
}

export function agentMessageHash(prevHash, row) {
  return crypto.createHash("sha256").update(`${prevHash}\n${canonicalAgentMessage(row)}`).digest("hex");
}

// Rows must be the complete log in seq order. Returns { ok, count } or { ok: false, brokenAt, reason }.
export function verifyAgentMessageChain(rows) {
  let prev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== prev) return { ok: false, brokenAt: row.seq, reason: "previous hash does not match" };
    if (agentMessageHash(prev, row) !== row.hash) return { ok: false, brokenAt: row.seq, reason: "message hash does not match its content" };
    prev = row.hash;
  }
  return { ok: true, count: rows.length };
}
