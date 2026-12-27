// #192 exercises the production archive readers against PostgreSQL and the real local Object Lock fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { credentialEnv, credentials, fixture, provisionBuckets, syntheticPolicy, tempDir } from "./helpers.js";
import { readerFixture, PG_SKIP } from "../helpers/archiveReaderPg.js";
import { assertPrivate, root } from "../helpers/credentialLifecycle.js";
import { generateSigningKeyPair } from "../../lib/archive/signing.js";
import { validatePolicy } from "../../lib/archive/policy.js";
import { createOperatorTransport } from "../../lib/archive/s3Transport.js";
import { verifyArchive } from "../../lib/archive/verify.js";

test("#192 A1 AC1/AC2: PostgreSQL archive rotation preserves audit and retained manifests through verify, reconcile and restore",
  { skip: PG_SKIP, timeout: 180_000 }, async (t) => {
    fixture();
    const f = await readerFixture(t);
    const source = await f.seed({ messages: 1, controlled: 1 });
    await source.close();
    const audit = await provisionBuckets(["clinical"]);
    const retained = await provisionBuckets(["agent-messages", "controlled-substances"], { retentionDays: 1827 });
    const input = syntheticPolicy({ ...audit, ...retained }, {
      classification: ["storage", "patient", "agent", "clinic", "system", "visit"].map((kind) => ({ match: `${kind}.*`, class: "clinical" })),
    });
    for (const name of Object.keys(retained)) input.classes[name].retention.days = 1827;
    const policy = validatePolicy(input);
    const configPath = path.join(f.directory, "archive.json");
    const config = {
      configFormat: 1, clinicId: f.clinicId, dataDir: f.directory, policyFile: "policy.json",
      signing: { keyId: "key-a", privateKeyFile: "a.key", publicKeyFile: "a.pub" },
      identities: { writer: credentialEnv("writer"), operator: credentialEnv("verifier") }, requestTimeoutMs: 5000, alerts: {},
    };
    const write = (filename, value) => writeFile(path.join(f.directory, filename), value, { mode: 0o600 });
    const saveConfig = () => write("archive.json", JSON.stringify(config));
    const keys = { a: generateSigningKeyPair(), b: generateSigningKeyPair() };
    await write("policy.json", JSON.stringify(input));
    for (const [name, key] of Object.entries(keys)) {
      await write(`${name}.key`, key.privateKeyPem);
      await write(`${name}.pub`, key.publicKeyPem);
    }
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("ARCHIVE_FIXTURE_") || key === "PATH")),
      VET_STORAGE: "postgres", DATABASE_URL: f.urlFor("app"), VET_ARCHIVE_READER_DATABASE_URL: f.urlFor("reader"),
    };
    async function cli(command, opts = []) {
      const proc = spawn(process.execPath, [path.join(root, "scripts/archive.js"), command, "--config", configPath, ...opts],
        { cwd: f.directory, env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (chunk) => { stdout += chunk; });
      proc.stderr.on("data", (chunk) => { stderr += chunk; });
      const [status] = await once(proc, "close");
      assertPrivate(assert, stdout + stderr, [...Object.values(f.passwords), ...Object.values(keys).flatMap((key) => key.privateKeyPem.split("\n").filter(Boolean))]);
      const json = stdout ? JSON.parse(stdout.trim()) : null;
      return { status, json, stderr };
    }
    const expectOk = async (command, args) => {
      const result = await cli(command, args);
      assert.equal(result.status, 0, result.stderr);
      return result.json;
    };

    await saveConfig();
    const first = await expectOk("run");
    assert.ok(first.archivedBatches > 0);
    assert.equal((await expectOk("verify")).ok, true);

    const nextSource = await f.seed({ messages: 0, controlled: 0 });
    await nextSource.appendAgentMessage({
      conversationId: "rotation", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request", content: "Synthetic after rotation",
    }, { actor: { type: "system", id: "clinic-agent", role: null, clinicId: f.clinicId } });
    await nextSource.close();
    config.signing = { keyId: "key-b", privateKeyFile: "b.key", verifyKeyFiles: { "key-a": "a.pub", "key-b": "b.pub" } };
    await saveConfig();
    const next = await expectOk("run");
    assert.ok(next.archivedBatches > 0);
    const report = await expectOk("verify");
    assert.equal(report.ok, true);
    assert.equal(report.eventCount, first.archivedEvents + next.archivedEvents);
    assert.equal(report.retained["agent-messages"].rowCount, 2);
    await expectOk("reconcile");
    // Restore requires a separate destination outside the original configured data directory.
    await expectOk("restore", ["--to", await tempDir(t, "vet-192-restored-")]);

    await t.test("#192 A2 AC1/AC2: the archive verifier reads both actual signing IDs from immutable versions", async (integration) => {
      const operator = createOperatorTransport({ policy, credentials: credentials("verifier") });
      integration.after(() => operator.close());
      const verified = await verifyArchive({ operator, policy, clinicId: f.clinicId,
        keyring: new Map([["key-a", keys.a.publicKeyPem], ["key-b", keys.b.publicKeyPem]]) });
      assert.equal(verified.ok, true);
      const signatures = await Promise.all(verified.batches.map(async (batch) =>
        JSON.parse((await operator.readVersion(batch)).body).signature.keyId));
      assert.deepEqual(new Set(signatures), new Set(["key-a", "key-b"]));
    });

    config.signing.privateKeyFile = "a.key";
    await saveConfig();
    assert.equal((await cli("run")).status, 2, "the active private key must match its advertised public key");

    delete config.signing.verifyKeyFiles["key-a"];
    await saveConfig();
    const refused = await cli("verify");
    assert.equal(refused.status, 3);
    assert.ok(refused.json.problems.some(({ code }) => code === "signature_key_unknown"));
    assert.ok(!refused.json.problems.some(({ code }) => code === "signature_invalid"));
  });
