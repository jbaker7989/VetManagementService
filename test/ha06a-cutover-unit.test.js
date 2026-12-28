import assert from "node:assert/strict";
import test from "node:test";

const old = [{ version: "009-migration-compatibility.sql", checksum: "old", contract: null }];
const contracted = [...old, { version: "990-contract.sql", checksum: "new", contract: "1.0.0" }];

function fake(calls, failed) {
  let migrated = false;
  const record = (name, result) => async () => {
    calls.push(name);
    if (failed === name) throw new Error(`synthetic ${name} failure`);
    return result;
  };
  return {
    enableMaintenance: record("maintenance on"),
    stopReplicas: record("stop"),
    restorePoint: record("backup", "restore.dump"),
    async ledger() { return migrated ? contracted : old; },
    async migrate() { await record("migrate")(); migrated = true; },
    restore: record("restore"),
    startReplicas: record("start"),
    waitReady: record("ready"),
    disableMaintenance: record("maintenance off"),
  };
}

test("HA-06a AC1/AC3: write the restore point before migrating and reopen only after readiness", async () => {
  const { runCutover } = await import("../scripts/db-cutover.js");
  const calls = [];
  const messages = [];
  await runCutover({ action: "cutover", operations: fake(calls), log: (message) => messages.push(message) });
  assert.deepEqual(calls, ["maintenance on", "stop", "backup", "migrate", "start", "ready", "maintenance off"]);
  assert.ok(messages.some((message) => /contract migration committed/i.test(message)));
});

test("HA-06a AC1/AC2: backup, migration and readiness errors leave maintenance active", async () => {
  const { runCutover } = await import("../scripts/db-cutover.js");
  const cases = {
    backup: ["maintenance on", "stop", "backup"],
    migrate: ["maintenance on", "stop", "backup", "migrate"],
    ready: ["maintenance on", "stop", "backup", "migrate", "start", "ready"],
  };
  for (const [failed, expected] of Object.entries(cases)) {
    const calls = [];
    await assert.rejects(runCutover({ action: "cutover", operations: fake(calls, failed), log: () => {} }), /maintenance/i);
    assert.deepEqual(calls, expected);
  }
});

test("HA-06a AC2: restore only while stopped and distinguish the two recovery paths", async () => {
  const { runCutover, rollbackGuidance } = await import("../scripts/db-cutover.js");
  const calls = [];
  await runCutover({ action: "restore", operations: fake(calls), log: () => {} });
  assert.deepEqual(calls, ["maintenance on", "stop", "restore", "start", "ready", "maintenance off"]);
  await runCutover({ action: "fix-forward", operations: fake([]), log: () => {} });
  assert.match(rollbackGuidance(old, contracted), /contract.*restore.*fix-forward/i);
  assert.match(rollbackGuidance(old, old), /unchanged.*previous/i);
  assert.match(rollbackGuidance(old, [...old, { version: "990-expand.sql", checksum: "new", contract: null }]), /changed.*restore.*fix-forward/i);
  assert.match(rollbackGuidance(old, null), /unknown.*restore.*fix-forward/i);
});
