import test from "node:test";
import assert from "node:assert/strict";
import { agentMessageHash, GENESIS_HASH, verifyAgentMessageChain } from "../lib/agentMessages.js";
import { sourceRowHash } from "../lib/archive/verify.js";
import { verifyLedger } from "../lib/storage/migrationCompatibility.js";

const version = "011-agent-hop-reader-floor.sql";
const checksum = "a".repeat(64);
const migration = { version, checksum, sql: "-- min-app-version: 1.0.0\nCREATE VIEW agent_hop_write_gate AS SELECT false AS enabled;" };

test("#342 unit AC1/AC3: ledger accepts the explicit bridge floor and refuses a legacy or incoherent reader", () => {
  const ledger = (floor) => [{ version, checksum, min_app_version: floor, applied_app_version: "1.1.0" }];
  assert.equal(verifyLedger(ledger("1.0.0"), [migration], "1.0.0").minAppVersion, "1.0.0");
  assert.throws(() => verifyLedger(ledger("1.1.0"), [], "1.0.0"), { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
  assert.equal(verifyLedger(ledger("1.1.0"), [migration], "1.1.0").minAppVersion, "1.1.0");
  assert.throws(() => verifyLedger(ledger("1.0.9"), [migration], "1.1.0"), /compatibility metadata mismatch/);
  assert.throws(() => verifyLedger(ledger(null), [migration], "1.1.0"), { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
  assert.throws(() => verifyLedger(ledger("1.1.0"), [{ ...migration, checksum: "b".repeat(64) }], "1.1.0"), /checksum mismatch/);
});

test("#342 unit AC3: old hashes remain stable and both hop fields remain verified in storage and archive", () => {
  const legacy = {
    seq: 1, messageId: "msg-342", conversationId: "conv-342", runId: null, fromAgent: "clinic", toAgent: "rx-recommendation",
    kind: "request", content: "synthetic consultation", initiator: { type: "staff", id: "vet-342", role: "veterinarian", clinicId: "north" },
    createdAt: "2026-12-30T12:00:00.000Z", eventId: "event-342", prevHash: GENESIS_HASH,
    hash: "f7f491ff8c228e1e9f2ab3e5a6311570ce0f99fdf2cef0ded34eaa6f7cf765aa",
  };
  const root = { ...legacy, seq: 2, messageId: "root-342", prevHash: legacy.hash, depth: 1, parentMessageId: null };
  root.hash = agentMessageHash(root.prevHash, root);
  const child = { ...root, seq: 3, messageId: "child-342", prevHash: root.hash, depth: 2, parentMessageId: root.messageId };
  child.hash = agentMessageHash(child.prevHash, child);
  assert.equal(agentMessageHash(GENESIS_HASH, legacy), legacy.hash);
  assert.deepEqual(verifyAgentMessageChain([legacy, root, child]), { ok: true, count: 3 });
  for (const edit of [{ depth: 1 }, { parentMessageId: "unrelated-342" }]) {
    assert.equal(verifyAgentMessageChain([legacy, root, { ...child, ...edit }]).brokenAt, 3);
  }
  const archived = {
    message_id: child.messageId, conversation_id: child.conversationId, run_id: child.runId, from_agent: child.fromAgent,
    to_agent: child.toAgent, kind: child.kind, content: child.content, initiator: JSON.stringify(child.initiator),
    created_at: child.createdAt, event_id: child.eventId, prev_hash: child.prevHash, parent_message_id: root.messageId, depth: 2,
  };
  assert.equal(sourceRowHash("agent_messages", archived), child.hash);
  assert.notEqual(sourceRowHash("agent_messages", { ...archived, depth: 1 }), child.hash);
});
