// #36: the "opening while another process creates the database" checks use explicit readiness
// and release signals instead of timing. The child helper holds the lock until the parent says
// "release", so a slow or loaded host can delay each step without changing the outcome.
// All data is synthetic and temporary.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { isPending, waitForLine } from "./helpers/child-signal.js";
import { waitForReady } from "./helpers/readiness.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const CHILD = path.join(HERE, "helpers", "review-child.js");
const patients = [
  { id: "p-0001", name: "Race Cat", species: "cat", owner: { name: "Synthetic Race Owner", phone: "555-036-0001", email: "race@example.test", address: null } },
  { id: "p-0002", name: "Race Dog", species: "dog", owner: { name: "Synthetic Race Owner", phone: "555-036-0001", email: "race@example.test", address: null } },
];

test("#36 unit: waitForLine resolves only on the complete line, even split across chunks", async () => {
  const stream = new PassThrough();
  const waiting = waitForLine(stream, "held");
  stream.write("noise\nhe");
  assert.equal(await isPending(waiting), true, "a partial line is not the signal");
  stream.write("ld\nafter\n");
  await waiting;
  const late = new PassThrough();
  const lateWait = waitForLine(late, "held");
  late.write("held-ish\n");
  assert.equal(await isPending(lateWait), true, "a line that only starts with the signal is not the signal");
  late.end("held\n");
  await lateWait;
});

test("#36 unit: waitForLine rejects, with what was read, when the stream ends or the bound passes without the line", async () => {
  const ended = new PassThrough();
  const endedWait = waitForLine(ended, "held");
  ended.end("starting\nheld");
  await assert.rejects(endedWait, /ended before "held".*starting/s);
  const silent = new PassThrough();
  await assert.rejects(waitForLine(silent, "held", { timeoutMs: 20 }), /no "held" within 20 ms/);
  silent.destroy();
});

test("#36 unit: isPending tells a waiting promise from a settled one", async () => {
  assert.equal(await isPending(new Promise(() => {})), true);
  assert.equal(await isPending(Promise.resolve(1)), false);
  const rejected = Promise.reject(new Error("synthetic"));
  assert.equal(await isPending(rejected), false);
  await rejected.catch(() => {});
});

async function legacyDir() {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-open-race-"));
  const dir = path.join(root, "memory");
  await mkdir(dir);
  await writeFile(path.join(dir, "patients.json"), JSON.stringify(patients));
  await writeFile(path.join(dir, "visits.json"), "[]");
  return { root, dir };
}

// Starts the child that holds a write lock on a brand-new database until release() is called.
// `ready` resolves once the child reports the lock is held.
function holdNewDatabase(dir) {
  const holder = spawn(process.execPath, [CHILD, dir, "hold-new", "{}"], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(holder, "close").then(([code]) => code);
  holder.stdin.on("error", () => {}); // a holder that already died must not crash the parent on release
  const release = () => { if (!holder.stdin.writableEnded) holder.stdin.end("release\n"); return exited; };
  return { ready: waitForLine(holder.stdout, "held"), release, exited };
}

test("#36 integration: the child holds the lock until it is told to release, however long that takes", async (t) => {
  const { root, dir } = await legacyDir();
  const { ready, release, exited } = holdNewDatabase(dir);
  t.after(async () => { await release(); await rm(root, { recursive: true, force: true }); });
  await ready;
  // Far longer than the old fixed 600 ms hold: the lock is still held, so the child has not exited.
  assert.equal(await isPending(exited, 800), true, "the holder waits for the release signal, not a timer");
  assert.equal(await release(), 0, "the holder commits and exits cleanly once released");
});

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("#36 e2e: node server.js started while another process creates the database becomes ready once the lock is released", async (t) => {
  const { root, dir } = await legacyDir();
  const { ready, release, exited } = holdNewDatabase(dir);
  let server;
  let store;
  // One ordered cleanup (node:test runs t.after hooks first in, first out): server, holder, store, files.
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) { server.kill("SIGKILL"); await once(server, "exit"); }
    await release();
    await store?.close();
    await rm(root, { recursive: true, force: true });
  });
  await ready;

  const port = await freePort();
  server = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT, env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dir, HOST: "127.0.0.1", PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stderr.on("data", (chunk) => { output += chunk; });
  await waitForLine(server.stdout, (line) => line.includes("running at"), { timeoutMs: 15000 });

  const url = `http://127.0.0.1:${port}`;
  const probe = async (route, init) => { const response = await fetch(`${url}${route}`, init); return { status: response.status, body: await response.text() }; };
  // While the other process holds the lock, the server's open is waiting, so it is not ready yet.
  assert.equal((await probe("/readyz")).status, 503, "not ready while the database is still being created elsewhere");
  assert.equal(await isPending(exited), true, "the lock was still held during that probe");

  assert.equal(await release(), 0);
  assert.equal((await waitForReady((signal) => probe("/readyz", { signal }), { timeoutMs: 10000 })).status, 200,
    "the waiting open completes after the release instead of failing");
  const stopped = once(server, "exit");
  server.kill("SIGTERM");
  await stopped;
  assert.doesNotMatch(output, /recovery: interrupted workflow recovery failed|STORAGE_BUSY|database is locked/i, output);

  store = createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
  // #209: neither process reads the legacy files beside the database; it is created exactly once, empty.
  assert.deepEqual((await store.listPatients()).map(({ id }) => id), [], "startup imports no legacy JSON");
  assert.equal((await store.listAuditEvents()).filter(({ action }) => action === "storage.migrate").length, 1, "the database was initialized exactly once");
});
