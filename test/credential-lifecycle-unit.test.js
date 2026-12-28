import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { buildManifest, GENESIS, verifyManifest } from "../lib/archive/batch.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { createRequestGuard, readMachineClients } from "../lib/requestGuard.js";
import { prometheusTools } from "./helpers/prometheus.js";

const digest = (token) => createHash("sha256").update(token).digest("hex");

test("#192 U1 AC1/AC3: overlap preserves each token's permissions and the deadline is exclusive", async () => {
  const tokens = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
  const records = [
    { id: "mcp", sha256: digest(tokens[0]), exp: 100, permissions: ["propose"] },
    { id: "mcp", sha256: digest(tokens[1]), exp: 200, permissions: ["read"] },
  ];
  let time = 99_999;
  const denials = [];
  const guard = createRequestGuard({
    env: { VET_MODE: "production", VET_API_CLIENTS: JSON.stringify(records) }, now: () => time,
    recordDenial: (event) => denials.push(event),
  });
  async function authenticate(token) {
    const res = { locals: { origin: "http://localhost" }, set() { return this; },
      status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await guard.checkApi({ method: "GET", headers: { authorization: `Bearer ${token}` }, headersDistinct: {} }, res, () => { res.statusCode = 200; });
    return res;
  }
  assert.deepEqual([...(await authenticate(tokens[0])).locals.machineClient.permissions], ["propose"]);
  assert.deepEqual([...(await authenticate(tokens[1])).locals.machineClient.permissions], ["read"]);
  time = 100_000;
  const expired = await authenticate(tokens[0]);
  assert.equal(expired.statusCode, 401);
  assert.deepEqual(expired.body, { error: "Valid client credential required" });
  assert.equal((await authenticate(tokens[1])).locals.machineClient.id, "mcp");
  assert.deepEqual(denials.map(({ metadata }) => metadata.reason), ["credential_expired"]);
  assert.ok(tokens.every((token) => !JSON.stringify(denials).includes(token)));

  const { exp: _, ...legacy } = records[0];
  assert.equal(readMachineClients(JSON.stringify([legacy])).length, 1);
  for (const invalid of [[legacy], [{ ...legacy, exp: null }], [{ ...legacy, exp: 1.5 }], [{ ...legacy, exp: "100" }],
    [...records, { ...records[0], sha256: digest(randomBytes(32)) }], [records[0], records[0]]]) {
    assert.throws(() => readMachineClients(JSON.stringify(invalid), { requireExpiry: true }), /VET_API_CLIENTS/);
  }
  const sparse = Array.from({ length: 257 }, (_, index) => ({ ...records[0], id: `test-${index}`, sha256: digest(randomBytes(32)) }));
  assert.throws(() => readMachineClients(JSON.stringify(sparse)), /VET_API_CLIENTS/);
});

test("#192 U2 AC1/AC2: key IDs select a single trusted key and missing or unsafe IDs fail closed", () => {
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const signer = createSigner({ privateKeyPem: a.privateKeyPem, keyId: "key-a" });
  const { body } = buildManifest({ clinicId: "north", archiveClass: "clinical", policyVersion: "1", batchIndex: 0,
    previousBatchHash: GENESIS, records: [{ clinicId: "north", clinicProvenance: "bound", sequence: 1, eventId: "synthetic" }], signer });
  const options = { clinicId: "north", keyring: new Map([["key-a", a.publicKeyPem], ["key-b", b.publicKeyPem]]) };
  assert.deepEqual(verifyManifest(body, options).errors, []);
  assert.deepEqual(verifyManifest(body, { clinicId: "north", publicKeyPem: a.publicKeyPem }).errors, []);
  assert.deepEqual(verifyManifest(body, { ...options, keyring: new Map() }).errors, ["signature_key_unknown"]);
  for (const [id, reason] of [[undefined, "signature_key_missing"], ["../a", "signature_key_invalid"], ["__proto__", "signature_key_invalid"],
    ["key-c", "signature_key_unknown"], ["key-b", "signature_invalid"]]) {
    const manifest = JSON.parse(body);
    manifest.signature.keyId = id;
    assert.deepEqual(verifyManifest(JSON.stringify(manifest), options).errors, [reason]);
    if (id === undefined) assert.deepEqual(verifyManifest(JSON.stringify(manifest), { clinicId: "north", publicKeyPem: a.publicKeyPem }).errors, [reason]);
  }
});

test("#192 U3 AC3: credential expiry changes with the clock and exposes only configuration slots", async () => {
  const { collectCredentialExpiry } = await import("../lib/credentialExpiry.js");
  const clients = [{ id: "synthetic-private-name", exp: 120 }, { id: "untracked-legacy" }, { id: "private-next", exp: 130 }];
  let at = 120_000;
  const collect = async () => (await collectCredentialExpiry({ clients, env: {}, now: () => at })).samples;
  assert.deepEqual(await collect(), [
    { labels: { kind: "machine_token", id: "1" }, value: 0 },
    { labels: { kind: "machine_token", id: "3" }, value: 10 },
  ]);
  at += 1000;
  assert.equal((await collect())[0].value, -1);
});

const tools = prometheusTools();
test("#192 U4 AC3: OBS-03 credential and certificate alert thresholds", { skip: tools.skip ?? false }, () => {
  const result = tools.promtool(["test", "rules", "deploy/prometheus/tests/credential-lifecycle.test.yml"]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SUCCESS/);
});
