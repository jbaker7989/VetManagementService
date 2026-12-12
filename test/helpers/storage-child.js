// Real separate process that opens the clinic store, used by #15 crash/concurrency tests.
// Usage: node storage-child.js <dataDir> <command> <json-args>
//   write-many {prefix,count}            create `count` patients, print results
//   mutate {input,context,crashAt?}     one mutatePatient; crashAt "before-commit" | "after-commit" SIGKILLs this process
//   read                                 print patients and audit events from the authority
import path from "node:path";
import { createStore } from "../../lib/store.js";

const [dataDir, command, rawArgs = "{}"] = process.argv.slice(2);
const args = JSON.parse(rawArgs);
const crash = () => process.kill(process.pid, "SIGKILL");
const store = createStore({
  patientsPath: path.join(dataDir, "patients.json"),
  visitsPath: path.join(dataDir, "visits.json"),
  hooks: {
    beforeCommit: args.crashAt === "before-commit" ? crash : undefined,
    afterCommit: args.crashAt === "after-commit" ? crash : undefined,
  },
});

const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");
try {
  if (command === "write-many") {
    const results = [];
    for (let i = 0; i < args.count; i += 1) {
      const { record, event } = await store.mutatePatient({ name: `${args.prefix} ${i}`, species: "cat" }, { source: "test" });
      results.push({ id: record.id, eventId: event.eventId, sequence: event.sequence });
    }
    out(results);
  } else if (command === "mutate") {
    const { record, event, replayed } = await store.mutatePatient(args.input, args.context);
    out({ record, event, replayed });
  } else if (command === "read") {
    out({ patients: await store.listPatients(), events: await store.listAuditEvents({ limit: 10000 }) });
  } else {
    throw new Error("unknown command");
  }
} catch (error) {
  out({ error: { code: error.code ?? null, status: error.status ?? null, message: error.message } });
  process.exitCode = 1;
} finally {
  await store.close?.();
}
