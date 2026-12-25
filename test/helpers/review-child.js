// Separate Node process for the independent cycle 1 review (test/cycle1-review.test.js).
// Usage: node review-child.js <dataDir> <command> <json-args>
//   open                     open the clinic store (first open migrates legacy JSON) and report events
//   append {requestId,...}   one appendAuditEvent with a fixed request ID after a shared start time
//   hold-new                 like another process mid-way through creating the database: takes a write
//                            lock on a brand-new, not-yet-WAL vetscribe.sqlite, prints "held", and keeps
//                            the lock until it reads "release" on stdin (or stdin closes). #36: the parent
//                            decides when the lock is released, so no timing is assumed.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createStore } from "../../lib/store.js";

const [dataDir, command, rawArgs = "{}"] = process.argv.slice(2);
const args = JSON.parse(rawArgs);
if (command === "hold-new") {
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"));
  db.exec("BEGIN IMMEDIATE");
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  process.stdout.write("held\n");
  await new Promise((resolve) => {
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { input += chunk; if (input.split("\n").includes("release")) resolve(); });
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  db.exec("COMMIT");
  db.close();
  process.exit(0);
}
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
// Start together so the processes really contend for the first open / the write lock.
if (args.startAt) await new Promise((resolve) => setTimeout(resolve, Math.max(0, args.startAt - Date.now())));
try {
  if (command === "open") {
    const patients = await store.listPatients();
    out({ patients: patients.length, events: (await store.listAuditEvents({ limit: 10000 })).map(({ action, eventId }) => ({ action, eventId })) });
  } else if (command === "append") {
    const event = await store.appendAuditEvent({
      action: "patient_contact_read", outcome: "success", actor: { type: "system", id: "review-child", clinicId: null, role: "service" },
      target: { type: "patient", id: "p-0001" }, requestId: args.requestId, metadata: { source: "test", fields: ["owner"] },
    });
    out({ eventId: event.eventId, sequence: event.sequence });
  } else {
    throw new Error("unknown command");
  }
} catch (error) {
  out({ error: { code: error.code ?? null, message: error.message } });
  process.exitCode = 1;
} finally {
  await store.close();
}
