import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { dockerAvailable, migrationDeployment } from "../helpers/migration-deploy-fixture.js";

test("HA-06a AC1–AC3: incompatible roll is refused, cutover serves maintenance, restore recovers the old release", {
  skip: !dockerAvailable, timeout: 360_000,
}, async (t) => {
  const deployment = await migrationDeployment(t);
  await deployment.image("contract", "990-synthetic-contract.sql", [
    "-- min-app-version: 2.0.0", "-- contract: 2.0.0 Synthetic cutover-only fixture",
    "SELECT pg_sleep(1.25);", "CREATE TABLE synthetic_contract (id text);",
    "ALTER TABLE synthetic_contract RENAME COLUMN id TO synthetic_id;",
  ].join("\n"), "2.0.0");
  await deployment.start();
  const originals = await deployment.replicas();
  const cookie = (await readFile(deployment.smokeArgs[3], "utf8")).trim();
  const patients = async () => {
    const result = await deployment.http("/api/patients", {
      headers: { Cookie: cookie, Origin: deployment.smokeArgs[1], "X-Requested-With": "vet-agent" },
    });
    assert.equal(result.status, 200);
    assert.match(result.body, /Synthetic Pet/);
  };
  await patients();
  await assert.rejects(deployment.command("rolling-deploy.js", "roll", "contract"), /database cutover procedure/i);
  assert.deepEqual(await deployment.replicas(), originals);
  const backups = path.join(deployment.dir, "backups");
  await mkdir(backups, { mode: 0o700 });
  let outcome;
  const cutting = deployment.command("db-cutover.js", "cutover", "contract", backups).then(
    (result) => { outcome = { result }; }, (error) => { outcome = { error }; });
  const deadline = Date.now() + 50_000;
  let observed;
  while (!outcome && Date.now() < deadline) {
    const response = await deployment.http("/api/patients");
    if (response.status === 503) { observed = response; break; }
    await delay(100);
  }
  await cutting;
  if (outcome.error) throw outcome.error;
  assert.ok(observed, "the public client saw maintenance");
  assert.equal(observed.headers["retry-after"], "30");
  assert.match(observed.body, /updating/i);
  assert.match(outcome.result.stdout, /contract migration committed/i);
  const elapsed = /Maintenance window: (\d+) ms/.exec(outcome.result.stdout)?.[1];
  assert.ok(Number(elapsed) > 0);
  const current = await deployment.replicas();
  for (const [i, id] of current.entries()) assert.ok(id && id !== originals[i]);
  for (const replica of ["app1", "app2"]) {
    await deployment.compose("exec", "-T", "proxy", "wget", "-qO", "/dev/null", `http://127.0.0.1:8080/probe/${replica}/readyz`);
  }
  await assert.rejects(deployment.compose("run", "--rm", "--no-deps", "app1", "node", "scripts/migration-status.js"),
    /SCHEMA_APP_VERSION_UNSUPPORTED/);
  assert.equal((await deployment.http("/readyz")).status, 200);
  await patients();
  const files = await readdir(backups);
  assert.equal(files.length, 1);
  const archive = path.join(backups, files[0]);
  assert.equal((await stat(archive)).mode & 0o777, 0o600);
  await deployment.command("db-cutover.js", "restore", "previous", archive);
  assert.equal((await deployment.http("/readyz")).status, 200);
  await patients();
  for (const replica of ["app1", "app2"]) {
    const { stdout } = await deployment.compose("exec", "-T", replica, "node", "scripts/migration-status.js");
    assert.doesNotMatch(stdout, /990-synthetic-contract/);
  }
  t.diagnostic(`Synthetic Compose cutover maintenance window: ${elapsed} ms`);
});
