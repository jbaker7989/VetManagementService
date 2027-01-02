import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const MCP = fileURLToPath(new URL("../../agent-home/mcp/server.js", import.meta.url));
const PROBE = fileURLToPath(new URL("./mcp-audit-tracker-probe.js", import.meta.url));

export async function startMcp(t, env, { probe = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-302-"));
  const child = spawn(process.execPath, [...(probe ? ["--import", PROBE] : []), MCP], {
    cwd: directory,
    env: { VET_MODE: "development", VET_DATA_DIR: directory, ...(probe ? { NODE_ENV: "test" } : {}), ...env },
    stdio: ["pipe", "pipe", "pipe", ...(probe ? ["ipc"] : [])],
  });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = "";
  let id = 0;
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    await rm(directory, { recursive: true, force: true });
  });

  function send(message) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await lines.next();
    assert.equal(line.done, false, stderr);
    const frame = JSON.parse(line.value);
    assert.equal(frame.id, id);
    assert.ok(frame.result, JSON.stringify(frame));
    return frame.result;
  }

  return {
    async initialize() {
      await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vet-302", version: "1.0.0" } });
      send({ method: "notifications/initialized" });
    },
    async read() {
      const result = await request("tools/call", { name: "list_patients", arguments: {} });
      assert.equal(result.isError, undefined, JSON.stringify(result));
    },
    async stats(advanceMs) {
      const message = once(child, "message");
      child.send({ advanceMs });
      const [stats] = await message;
      return stats;
    },
    async close() {
      child.stdin.end();
      const [code, signal] = await closed;
      return { code, signal, stderr };
    },
  };
}
