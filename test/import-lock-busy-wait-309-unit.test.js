import test from "node:test";
import assert from "node:assert/strict";
import { storageBusy, storageUnavailable } from "../lib/storage/errors.js";
import { LOCK_KIND } from "../lib/storage/sqliteAuthority.js";
import * as importer from "../scripts/migrate-legacy-json.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";

test("#309 unit AC1: two busy attempts can be followed by a successful lock", async () => {
  const lock = {};
  let attempts = 0;
  const authority = { async acquireLock(name) {
    assert.equal(name, importer.IMPORT_LOCK);
    if (++attempts <= 2) throw storageBusy();
    return lock;
  } };
  assert.equal(await importer.acquireImportLock(authority, 1000), lock);
  assert.equal(attempts, 3);
});

test("#309 unit AC1: persistent busy returns no lock at the deadline", async () => {
  let attempts = 0;
  const authority = { async acquireLock() { attempts++; throw storageBusy(); } };
  const started = performance.now();
  assert.equal(await importer.acquireImportLock(authority, 150), null);
  assert.ok(performance.now() - started >= 145, "the deadline was reached");
  assert.ok(attempts >= 2, "one busy response did not end the wait");
});

test("#309 unit AC1: a different storage error propagates on the first attempt", async () => {
  const failure = storageUnavailable();
  let attempts = 0;
  await assert.rejects(async () => importer.acquireImportLock({
    async acquireLock() { attempts++; throw failure; },
  }, 1000), (error) => error === failure);
  assert.equal(attempts, 1);
});

for (const rollback of [false, true]) {
  test(`#309 unit AC3: a write crossing lease expiry keeps its fence after ${rollback ? "rollback" : "commit"}`, async (t) => {
    const { authority } = await sqliteFactory(t);
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const name = "atomic-lease-renewal";
    const lock = await authority.acquireLock(name, { ttlMs: 5000 });
    const load = () => authority.read((tx) => tx.getLease(LOCK_KIND, name));
    const initial = await load();
    const failure = new Error("synthetic rollback");
    const write = authority.write((tx) => tx.setMeta("lease_unit_write", "complete"), {
      beforeCommit() {
        t.mock.timers.tick(8000);
        if (rollback) throw failure;
      },
    });
    if (rollback) await assert.rejects(write, (error) => error === failure);
    else await write;
    const renewed = await load();
    assert.equal(renewed.fence, lock.fence);
    assert.equal(renewed.owner, initial.owner);
    assert.equal(renewed.expiresAt, Date.now() + 5000);
    assert.equal(await authority.read((tx) => tx.getMeta("lease_unit_write")), rollback ? null : "complete");
  });
}
