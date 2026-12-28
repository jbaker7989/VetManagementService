// Round 25 validation V2: scripts/compat-previous-release.sh with VET_COMPAT_REUSE_NODE_MODULES=1 links the candidate's
// node_modules into the previous release's worktree. That is faithful only when both lockfiles install the same package
// tree, so the check compares every installed package, not the whole file: a range added to the root manifest for a
// package that was already installed at the same version (#297's esbuild, already there through tsx) changes no
// installed byte and must not fail the gate, while any installed package difference still refuses reuse.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { installedTreeDifference } from "../scripts/lock-tree-match.js";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/lock-tree-match.js", import.meta.url));
const lock = (extra = {}) => ({
  name: "vet-agent-build", version: "1.0.0", lockfileVersion: 3, requires: true,
  packages: {
    "": { name: "vet-agent-build", version: "1.0.0", dependencies: { pg: "8.23.1" }, devDependencies: { tsx: "^4.23.12" }, ...extra.root },
    "node_modules/pg": { version: "8.23.1", resolved: "https://registry.npmjs.org/pg/-/pg-8.23.1.tgz", integrity: "sha512-a" },
    "node_modules/esbuild": { version: "0.28.2", dev: true, resolved: "https://registry.npmjs.org/esbuild/-/esbuild-0.28.2.tgz", integrity: "sha512-b" },
    ...extra.packages,
  },
});

test("round 25 V2 unit: only a root manifest change keeps the installed tree the same; any installed difference refuses reuse", () => {
  assert.equal(installedTreeDifference(lock(), lock()), null);
  assert.equal(installedTreeDifference(lock(), lock({ root: { devDependencies: { esbuild: "0.28.2", tsx: "^4.23.12" } } })), null,
    "a new direct dependency on an already-installed package installs nothing new");
  assert.equal(installedTreeDifference(lock(), lock({ root: { version: "1.0.1" } })), null);
  assert.equal(installedTreeDifference(lock(), lock({ packages: { "node_modules/pg": { version: "8.23.2", resolved: "x", integrity: "sha512-c" } } })), "node_modules/pg");
  assert.equal(installedTreeDifference(lock(), lock({ packages: { "node_modules/acorn": { version: "8.19.2" } } })), "node_modules/acorn");
  const { "node_modules/esbuild": _gone, ...fewer } = lock().packages;
  assert.equal(installedTreeDifference(lock(), { ...lock(), packages: fewer }), "node_modules/esbuild");
  assert.equal(installedTreeDifference(lock(), { ...lock(), lockfileVersion: 2 }), "lockfileVersion");
});

test("round 25 V2 integration: the CLI exits 0 for the same installed tree and 1, naming the package, otherwise", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-r25-v2-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const write = async (name, value) => { const file = path.join(directory, name); await writeFile(file, JSON.stringify(value)); return file; };
  const previous = await write("previous.json", lock());
  const same = await write("same.json", lock({ root: { devDependencies: { esbuild: "0.28.2", tsx: "^4.23.12" } } }));
  const changed = await write("changed.json", lock({ packages: { "node_modules/pg": { version: "8.24.0" } } }));
  await exec(process.execPath, [script, previous, same]);
  await assert.rejects(exec(process.execPath, [script, previous, changed]), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /installed package trees differ at node_modules\/pg/);
    return true;
  });
});
