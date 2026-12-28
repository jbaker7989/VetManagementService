import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRELOAD = new URL("./helpers/fsWriteRecorder.js", import.meta.url).href;
const CHECKER = fileURLToPath(new URL("../scripts/check-storage-writes.js", import.meta.url));
const originalNodeOptions = process.env.NODE_OPTIONS;

async function directory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-storage-writes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function record(dir, source, ...args) {
  const log = path.join(dir, "writes.ndjson");
  const result = spawnSync(process.execPath, ["--import", PRELOAD, "--input-type=module", "-e", source, dir, ...args], {
    cwd: ROOT, env: { ...process.env, VET_FS_RECORD: log, NODE_OPTIONS: originalNodeOptions }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return log;
}

test("AC1 unit: preload records writes across Node filesystem APIs without changing their results", async (t) => {
  const dir = await directory(t);
  const log = record(dir, `
    import assert from "node:assert/strict";
    import fs, { mkdirSync, writeFileSync } from "node:fs";
    import { appendFile, copyFile, cp, lstat, mkdtemp, open, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
    import { finished } from "node:stream/promises";
    import { pathToFileURL } from "node:url";
    import path from "node:path";
    const at = name => path.join(process.argv[1], name);
    mkdirSync(at("folder"));
    writeFileSync(pathToFileURL(at("sync")), "sync");
    await new Promise((resolve, reject) => fs.writeFile(Buffer.from(at("callback")), "call", error => error ? reject(error) : resolve()));
    await writeFile(at("promise"), "promise");
    await appendFile(at("promise"), "append");
    assert.equal(fs.readFileSync(at("promise"), "utf8"), "promiseappend");
    const fd = fs.openSync(at("numeric"), fs.constants.O_CREAT | fs.constants.O_WRONLY);
    fs.writeSync(fd, "fd");
    fs.ftruncateSync(fd, 1);
    fs.closeSync(fd);
    const callbackFd = await new Promise((resolve, reject) => fs.open(at("callback-open"), "w", (error, fd) => error ? reject(error) : resolve(fd)));
    await new Promise((resolve, reject) => fs.write(callbackFd, Buffer.from("fd"), (error) => error ? reject(error) : resolve()));
    fs.closeSync(callbackFd);
    const handle = await open(at("handle"), "w+");
    await handle.writeFile("file");
    await handle.appendFile("more");
    await handle.truncate(4);
    await handle.close();
    await writeFile(at("read-only"), "read");
    await (await open(at("read-only"), "r")).close();
    await copyFile(at("sync"), at("copy"));
    await cp(at("copy"), at("cp"));
    fs.cpSync(at("cp"), at("cp-sync"));
    await rename(at("copy"), at("renamed"));
    await assert.rejects(rename(at("absent"), at("not-moved")), { code: "ENOENT" });
    await symlink(at("renamed"), at("link"));
    assert.ok((await lstat(at("link"))).isSymbolicLink());
    const stream = fs.createWriteStream(at("stream"));
    stream.end("stream");
    await finished(stream);
    const constructed = new fs.WriteStream(at("constructed"));
    constructed.end("stream");
    await finished(constructed);
    await unlink(at("link"));
    await rm(at("renamed"));
    const generated = await mkdtemp(at("generated-"));
    await realpath(generated);
    await assert.rejects(writeFile(at("missing/failure"), "test"), { code: "ENOENT" });
  `);
  const { readWriteRecords } = await import("../scripts/check-storage-writes.js");
  const records = await readWriteRecords(log);
  const targets = (operation) => records.filter((row) => row.operation === operation).map((row) => path.relative(dir, row.path));
  const expected = {
    mkdirSync: ["folder"], writeFileSync: ["sync"], writeFile: ["callback", "promise", "read-only", "missing/failure"],
    appendFile: ["promise"], openSync: ["numeric"], writeSync: ["numeric"], ftruncateSync: ["numeric"],
    open: ["callback-open", "handle"], write: ["callback-open"], "FileHandle.writeFile": ["handle"],
    "FileHandle.appendFile": ["handle"], "FileHandle.truncate": ["handle"], copyFile: ["copy"], cp: ["cp"],
    cpSync: ["cp-sync"], rename: ["copy", "renamed"], symlink: ["link"], createWriteStream: ["stream"],
    WriteStream: ["constructed"], unlink: ["link"], rm: ["renamed"],
  };
  for (const [operation, names] of Object.entries(expected)) {
    for (const name of names) assert.ok(targets(operation).includes(name), `${operation} must record ${name}`);
  }
  assert.ok(targets("mkdtemp").some((name) => /^generated-.{6}$/.test(name)));
  assert.ok(!targets("open").includes("read-only"));
  assert.ok(!targets("copyFile").includes("sync"));
  assert.ok(!targets("rename").includes("not-moved"));
  assert.ok(records.every(({ path: target }) => path.isAbsolute(target) && target !== log));
});

test("AC1 unit: allowlist respects path boundaries, symlink targets and the PostgreSQL override", async (t) => {
  const dir = await directory(t);
  const actualTemp = await realpath(os.tmpdir());
  const dataDir = path.join(dir, "clinic");
  const inside = [
    path.join(dir, "fixture.json"), path.join(actualTemp, "fixture.json"),
    path.join(ROOT, "eval/reports/report.json"), path.join(ROOT, "eval/captures/fixture.json"),
    path.join(ROOT, "agent-home/rx/catalog-manifest.json"), path.join(ROOT, "agent-home/rx/.catalog-stage-test/catalog-diff.md"),
    path.join(ROOT, "node_modules/.cache/cache.json"), path.join(dir, "clinic-extra/example.json"),
  ];
  const outside = [
    path.join(ROOT, "clinical.json"), path.join(ROOT, "agent-home/memory/clinical.json"),
    path.join(ROOT, "eval/reports-other/report.json"), path.join(ROOT, "eval/recordings/reviewed.json"),
    path.join(ROOT, "agent-home/rx/clinical.json"), path.join(dataDir, "clinical.json"), path.join(dir, "alias/clinical.json"),
  ];
  const { findUnexpectedWrites, readWriteRecords } = await import("../scripts/check-storage-writes.js");
  const rows = [...inside, ...outside].map((target) => ({ operation: "writeFile", path: target, realPath: target }));
  rows.at(-1).realPath = path.join(ROOT, "resolved-escape.json");
  const options = { dataDir, storage: "postgres" };
  assert.deepEqual(findUnexpectedWrites(rows, options).map((row) => row.path), outside);
  assert.deepEqual(findUnexpectedWrites(rows, { dataDir, storage: "sqlite" }).map((row) => row.path), outside.filter((target) => target !== outside.at(-2)));
  await assert.rejects(readWriteRecords(path.join(dir, "missing.ndjson")), { code: "ENOENT" });
});

test("AC1 integration: checker reports a repository write from a child with a scrubbed environment", async (t) => {
  const dir = await directory(t);
  const target = path.join(ROOT, `.vet-guard-test-${randomUUID()}`);
  t.after(() => existsSync(target) && rm(target, { force: true }));
  const log = record(dir, `
    import assert from "node:assert/strict";
    import { spawn, spawnSync } from "node:child_process";
    import { once } from "node:events";
    import { cpSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
    import { cp } from "node:fs/promises";
    import path from "node:path";
    const [dir, target] = process.argv.slice(1);
    writeFileSync(path.join(dir, "parent"), "synthetic");
    const source = 'require("node:fs").writeFileSync(process.argv[1], "synthetic")';
    const probe = spawnSync(process.execPath, ["-e", source, path.join(dir, "child")], { env: {}, encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
    const child = spawn(process.execPath, ["-e", source, target], { env: {}, stdio: "inherit" });
    assert.equal((await once(child, "exit"))[0], 0);
    const alias = path.join(dir, "checkout-link");
    symlinkSync(path.dirname(target), alias);
    writeFileSync(path.join(alias, path.basename(target)), "synthetic");
    const sourceTree = path.join(dir, "source-tree");
    mkdirSync(path.join(sourceTree, "nested"), { recursive: true });
    writeFileSync(path.join(sourceTree, "nested", path.basename(target)), "copied synthetic fixture");
    for (const [name, copy] of [["async", cp], ["sync", cpSync]]) {
      const destination = path.join(dir, name);
      mkdirSync(destination);
      symlinkSync(path.dirname(target), path.join(destination, "nested"));
      await copy(sourceTree, destination, { recursive: true, dereference: true });
      assert.equal(readFileSync(target, "utf8"), "copied synthetic fixture");
    }
    unlinkSync(target);
  `, target);
  const { readWriteRecords } = await import("../scripts/check-storage-writes.js");
  const records = await readWriteRecords(log);
  assert.ok(records.some((row) => row.path === path.join(dir, "child")));
  const throughAlias = path.join(dir, "checkout-link", path.basename(target));
  assert.ok(records.some((row) => row.path === throughAlias && row.realPath === target));
  for (const [name, operation] of [["async", "cp"], ["sync", "cpSync"]]) {
    const throughCopy = path.join(dir, name, "nested", path.basename(target));
    assert.ok(records.some((row) => row.operation === operation && row.path === throughCopy && row.realPath === target),
      `${operation} recorded a destination reached through a nested symlink`);
  }
  const checked = spawnSync(process.execPath, [CHECKER, log], { encoding: "utf8" });
  assert.equal(checked.status, 1, checked.stderr);
  assert.ok(checked.stderr.includes(target), checked.stderr);
  assert.ok(checked.stderr.includes(throughAlias), checked.stderr);
  assert.ok(!checked.stderr.includes(path.join(dir, "parent")), checked.stderr);
  assert.ok(!checked.stderr.includes(path.join(dir, "child")), checked.stderr);
});
