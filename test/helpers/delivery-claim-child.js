// Real separate process for the #17 delivery-claim tests. It opens the shared clinic SQLite store and
// calls the real outbox with a DURABLE synthetic witness transport: every send appends one line to a
// file before returning, so the parent can count side effects across processes.
// Usage: node delivery-claim-child.js <dataDir> <witnessFile> <mode: race|crash> <leaseMs> [startAtEpochMs]
//   race:  wait until startAt, then deliver; prints the result as JSON.
//   crash: SIGKILL itself when the transport starts sending r-2 (after r-1 was witnessed).
import path from "node:path";
import { appendFileSync } from "node:fs";
import { createStore } from "../../lib/store.js";
import { createDeliveryOutbox } from "../../lib/deliveryOutbox.js";

const [dataDir, witness, mode, leaseMs, startAt] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
await store.listPatients(); // open before the barrier so contenders race on the claim, not on startup
const transport = {
  channel: "synthetic",
  async send({ key, recipientId }) {
    if (mode === "crash" && recipientId === "r-2") process.kill(process.pid, "SIGKILL");
    appendFileSync(witness, `${process.pid} ${key}\n`);
    return { duplicate: false };
  },
};
const outbox = createDeliveryOutbox({
  dataStore: store, actor: { type: "system", id: "delivery", clinicId: null, role: "service" }, transports: { synthetic: transport }, leaseMs: Number(leaseMs),
});
if (startAt) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(startAt) - Date.now())));
const result = await outbox.deliver({ operationId: "claim-op-1", channel: "synthetic", recipientIds: ["r-1", "r-2", "r-3"] });
process.stdout.write(`${JSON.stringify({ pid: process.pid, status: result.status })}\n`);
await store.close();
