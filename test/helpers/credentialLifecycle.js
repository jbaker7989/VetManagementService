import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const secret = () => randomBytes(32).toString("hex");
export const client = (token, exp, id = "private-mcp-name", permissions = ["metrics-read", "propose"]) => ({
  id, exp, permissions, sha256: createHash("sha256").update(token).digest("hex"),
});
export const second = (ms = Date.now()) => Math.floor(ms / 1000);
export const assertPrivate = (assert, output, values) => {
  assert.ok(values.every((value) => !output.includes(value)), "synthetic secrets or configured private names appeared in output");
};

export async function workspace(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-192-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  return { directory, memory };
}

export function makeCertificate(directory) {
  const pem = path.join(directory, "synthetic-cert.pem");
  const result = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "13", "-subj",
    "/CN=synthetic-private-cert", "-keyout", path.join(directory, "synthetic-cert.key"), "-out", pem], { stdio: "ignore" });
  if (result.status !== 0) throw new Error("Could not make a synthetic test certificate");
  return pem;
}

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function launch(t, work, settings) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: work.directory, DOTENV_CONFIG_PATH: "/dev/null", VET_MODE: "development",
    VET_DATA_DIR: work.memory, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "3000", ...settings };
  const child = spawn(process.execPath, [path.join(root, "server.js")], { cwd: work.directory, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "close");
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    return exited;
  }
  t.after(stop);
  async function ready(route = "/readyz") {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && child.exitCode === null) {
      const response = await fetch(url + route, { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.ok) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Server did not reach ${route}`);
  }
  return { url, env, stop, ready, exited, output: () => output };
}
