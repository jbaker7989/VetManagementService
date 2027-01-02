import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startMcp } from "../../../test/helpers/mcp-audit-tracker-child.js";

const after = [];
const cleanup = { after: (fn) => after.push(fn) };
const invalid = { VET_AUDIT_TRACKER_MAX_KEYS: "abc" };
const cwd = await mkdtemp(path.join(os.tmpdir(), "vet-302-web-"));
try {
  const web = spawnSync(process.execPath, [fileURLToPath(new URL("../../../server.js", import.meta.url))], {
    cwd,
    env: { ...invalid, VET_MODE: "development", VET_DATA_DIR: cwd },
    encoding: "utf8",
    timeout: 5000,
  });
  console.log(`Web with cap=abc: exit ${web.status}, stderr: ${web.stderr.trim()}`);
  const mcp = await startMcp(cleanup, invalid);
  await mcp.initialize();
  await mcp.read();
  console.log(`MCP with cap=abc: initialize and list_patients succeeded, exit ${(await mcp.close()).code}`);

  const idle = await startMcp(cleanup, { VET_AUDIT_WINDOW_MS: "100" }, { probe: true });
  await idle.initialize();
  for (let i = 0; i < 40; i++) await idle.read();
  console.log(`After 40 stdio reads in distinct synthetic tracker sessions: ${JSON.stringify(await idle.stats())}`);
  await idle.stats(60_001); // Advance beyond the configured and default windows without running a tool call.
  await delay(450);
  console.log(`After advancing audit clock by 60,001 ms and idling 450 ms: ${JSON.stringify(await idle.stats())}`);
  console.log(`Idle MCP exit on stdin close: ${(await idle.close()).code}`);
} finally {
  for (const close of after) await close();
  await rm(cwd, { recursive: true, force: true });
}
