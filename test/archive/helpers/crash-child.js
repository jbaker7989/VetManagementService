// Real separate process for the #18 crash windows: archives against the real provider and SIGKILLs itself
// either just BEFORE the first send (after the batch intent is persisted) or immediately AFTER the provider
// durably acknowledges the first batch (before the checkpoint is advanced).
// Usage: node crash-child.js '<json {policy,dataDir,checkpointDir,privateKeyPem,crashAt:"before-send"|"after-ack"}>'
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
const kill = () => process.kill(process.pid, "SIGKILL");
await runArchiveCycle({
  store, policy, clinicId: "north", writer, checkpointDir: args.checkpointDir, nodeEnv: "test",
  signer: createSigner({ privateKeyPem: args.privateKeyPem, keyId: "synthetic-test-key" }), alerts: createAlertSink({}),
  hooks: args.crashAt === "before-send" ? { beforeSend: kill } : { afterAck: kill },
});
process.stdout.write("unexpected: completed without crashing\n");
