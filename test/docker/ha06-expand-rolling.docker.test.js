import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { dockerAvailable, migrationDeployment } from "../helpers/migration-deploy-fixture.js";

test("HA-06 AC1/AC3: compatible migration rolls through both replicas with zero failed TLS requests", {
  skip: !dockerAvailable, timeout: 360_000,
}, async (t) => {
  const deployment = await migrationDeployment(t);
  await deployment.image("expand", "990-synthetic-expansion.sql", "-- min-app-version: 1.0.0\nCREATE TABLE synthetic_expansion (id text);\n");
  await deployment.start();
  const originals = await deployment.replicas();
  const child = spawn(process.execPath, deployment.smokeArgs, { env: deployment.env, cwd: deployment.dir, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "close");
  t.after(async () => { child.kill(); await exited; });
  const events = [];
  createInterface({ input: child.stdout }).on("line", (line) => events.push(JSON.parse(line)));
  const deadline = Date.now() + 15_000;
  while (!events.some(({ operation, status }) => operation === "write" && status === 200) && Date.now() < deadline) await delay(100);
  assert.ok(events.some(({ operation, status }) => operation === "write" && status === 200));
  const startIndex = events.length;
  await deployment.command("rolling-deploy.js", "roll", "expand");
  const replacements = await deployment.replicas();
  for (const [i, id] of replacements.entries()) assert.ok(id && id !== originals[i]);
  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  assert.ok(events.slice(startIndex).some(({ operation }) => operation === "write"), "writes ran during overlap");
  assert.deepEqual(events.filter(({ ok }) => !ok), []);
  assert.equal((await deployment.http("/readyz")).status, 200);
  await deployment.command("rolling-deploy.js", "rollback", "previous");
  assert.equal((await deployment.http("/readyz")).status, 200);
  t.diagnostic(`${events.length} verified TLS requests, zero failures`);
});
