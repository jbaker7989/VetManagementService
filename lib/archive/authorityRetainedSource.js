// #140 DB-07: the #53 retained-table source read through the storage authority, for PostgreSQL (which has no clinic
// SQLite file for lib/storage/retainedTables.js openRetainedSource to open read-only). Same interface, but async:
// tables() and listRows(table, { afterSeq, limit }) resolve to the rows openRetainedSource returns, with the same
// allowlisted columns in the same representation (initiator as its stored JSON text), so archived batches and their
// hashes are identical on both adapters. Only read transactions are used; nothing is written.
import { archiveError } from "./errors.js";
import { RETAINED_COLUMNS, RETAINED_TABLES, retainedEntry } from "../storage/retainedTables.js";

const MAX_PAGE = 10000;

const agentRow = (m) => ({
  seq: m.seq, message_id: m.messageId, conversation_id: m.conversationId, run_id: m.runId ?? null, from_agent: m.fromAgent, to_agent: m.toAgent,
  kind: m.kind, content: m.content, initiator: typeof m.initiator === "string" ? m.initiator : JSON.stringify(m.initiator),
  created_at: m.createdAt, event_id: m.eventId, prev_hash: m.prevHash, hash: m.hash,
  parent_message_id: m.parentMessageId ?? null, depth: m.depth ?? null, // #56
});

const READERS = {
  agent_messages: async (tx, afterSeq, limit) => (await tx.listAgentMessages({ afterSeq, limit })).map(agentRow),
  controlled_substance_log: async (tx, afterSeq, limit) => (await tx.listControlledSubstances({ afterSeq, limit })).slice(0, limit),
};

const allowlisted = (table, row) => Object.fromEntries([["seq", Number(row.seq)], ...RETAINED_COLUMNS[table].map((column) => [column, row[column] ?? null])]);

export function createAuthorityRetainedSource({ authority }) {
  const read = async (work) => {
    try { return await authority.read(work); } catch (error) { throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE", error); }
  };
  return {
    // Every registry table exists on the authority schema. Counts page through the log in one read transaction.
    tables() {
      return read(async (tx) => {
        const result = [];
        for (const entry of RETAINED_TABLES) {
          let rowCount = 0;
          let lastSequence = 0;
          for (;;) {
            const page = await READERS[entry.table](tx, lastSequence, MAX_PAGE);
            if (!page.length) break;
            rowCount += page.length;
            lastSequence = Number(page.at(-1).seq);
            if (page.length < MAX_PAGE) break;
          }
          result.push({ ...entry, present: true, rowCount, lastSequence });
        }
        return result;
      });
    },
    listRows(table, { afterSeq = 0, limit = 1000 } = {}) {
      if (!retainedEntry(table)) return Promise.reject(new TypeError("Not a retained table"));
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(limit) || limit < 1) return Promise.reject(new TypeError("Invalid retained row query"));
      return read(async (tx) => (await READERS[table](tx, afterSeq, Math.min(limit, MAX_PAGE))).map((row) => allowlisted(table, row)));
    },
    close() {},
  };
}
