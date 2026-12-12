// Real separate process for the #18 crash window: archives against the real provider and SIGKILLs itself
// immediately after the provider durably acknowledges the first batch, BEFORE the checkpoint is written.
// Usage: node crash-after-ack-child.js '<json {policy,dataDir,checkpointDir,privateKeyPem}>'
import path from "node:path";
import { createStore } from "../../../lib/store.js";
import { validatePolicy } from "../../../lib/archive/policy.js";
import { createWriterTransport } from "../../../lib/archive/s3Transport.js";
import { createSigner } from "../../../lib/archive/signing.js";
import { createAlertSink } from "../../../lib/archive/alerts.js";
import { runArchiveCycle } from "../../../lib/archive/delivery.js";

const args = JSON.parse(process.argv[2]);
const policy = validatePolicy(args.policy);
const store = createStore({ patientsPath: path.join(args.dataDir, "patients.json"), visitsPath: path.join(args.dataDir, "visits.json") });
const writer = createWriterTransport({ policy, credentials: {
  accessKeyId: process.env.ARCHIVE_FIXTURE_WRITER_ACCESS_KEY, secretAccessKey: process.env.ARCHIVE_FIXTURE_WRITER_SECRET_KEY } });
await runArchiveCycle({
  store, policy, clinicId: "north", writer, checkpointDir: args.checkpointDir, nodeEnv: "test",
  signer: createSigner({ privateKeyPem: args.privateKeyPem, keyId: "synthetic-test-key" }), alerts: createAlertSink({}),
  hooks: { afterAck: () => process.kill(process.pid, "SIGKILL") },
});
process.stdout.write("unexpected: completed without crashing\n");
