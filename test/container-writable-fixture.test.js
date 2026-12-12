// PR #26 CI fix: unit coverage for the shared-group bind-mount fixture used by Docker tests.
// Linux bind mounts keep host UID/GID, so the image's non-root `node` user can write a host
// directory only through an explicit shared group. These checks need no Docker daemon.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSharedGroupDir, writeSharedGroupFile } from "./helpers/shared-group-dir.js";

describe("shared-group container fixture", () => {
  let base;
  before(async () => { base = await mkdtemp(path.join(os.tmpdir(), "shared-group-unit-")); });
  after(async () => { await rm(base, { recursive: true, force: true }); });

  it("grants owner and group full access, sets setgid, and grants nothing to others", async () => {
    const fixture = await createSharedGroupDir(path.join(base, "memory"));
    const info = await stat(fixture.dir);
    assert.ok(info.isDirectory());
    assert.equal(info.mode & 0o7777, 0o2770);
    assert.equal(info.mode & 0o007, 0, "fixture must not be world-accessible");
  });

  it("shares the directory's actual group with the container, whatever the runner's GID is", async () => {
    const fixture = await createSharedGroupDir(path.join(base, "group"));
    const { gid } = await stat(fixture.dir);
    assert.equal(fixture.gid, gid);
    assert.deepEqual(fixture.runArgs, ["--group-add", String(gid)]);
  });

  it("writes data files readable and writable by the shared group only", async () => {
    const fixture = await createSharedGroupDir(path.join(base, "files"));
    const file = await writeSharedGroupFile(fixture, "patients.json", "[]");
    const info = await stat(file);
    assert.equal(info.mode & 0o777, 0o660);
    assert.equal(info.gid, fixture.gid);
  });

  it("refuses to reuse an existing directory with unknown permissions", async () => {
    await createSharedGroupDir(path.join(base, "existing"));
    await assert.rejects(createSharedGroupDir(path.join(base, "existing")), { code: "EEXIST" });
  });
});
