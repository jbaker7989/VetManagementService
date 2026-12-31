import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sqliteTerminalFault } from "./helpers/auditFault.js";

test("SQLite audit fault fixture waits for an active writer before changing triggers", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-audit-fault-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "authority.sqlite");
  const setup = new DatabaseSync(file);
  setup.exec("CREATE TABLE audit_events (action TEXT)");
  setup.close();

  const child = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.stdout.write('writer-ready\\n');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, 150);
  `, file], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  });
  const [ready] = await once(child.stdout, "data");
  assert.match(String(ready), /writer-ready/);

  const fault = sqliteTerminalFault(file);
  await fault.install();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  const inspect = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(inspect.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name = 'fault_232_terminal'").get().count, 1);
  } finally { inspect.close(); }
  await fault.remove();
});
