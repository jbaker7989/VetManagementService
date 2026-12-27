#!/usr/bin/env node
// #21 admin-only retained-history migration CLI. Deliberately not exposed over HTTP.
// Run it directly (no package alias): node scripts/legacy-history-import.js <command> [options]
// Output carries counts, closed codes, source hashes and value-free labels only — never row content,
// clinical values, contact details or file paths. See docs/operations/legacy-history-import.md.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStore } from "../lib/store.js";
import { checkStoredIdentifiers, runLegacyHistoryImport } from "../lib/legacyHistoryImport.js";

const USAGE = `Usage: node scripts/legacy-history-import.js <command> --data-dir <dir> [options]
  inventory      list every retained history source with hash, size, rows and time range
  dry-run        classify every row and report accepted/rejected/duplicate counts; writes nothing
  apply          import accepted rows in bounded batches, then record one reconciled run summary
  check-ids      report records whose IDs cannot be named in audit history (counts/positions only)
Options:
  --clinic-id <id>            required for inventory/dry-run/apply; must equal the volume's binding
  --change-log <file>         extra pre-#15 change log (repeatable)
  --activity-export <file>    pre-#15 activity log or versioned audit export (repeatable)
  --batch-size <n>            rows per import transaction (default 500, max 5000)
  --max-bytes <n>             per-source byte limit (default 67108864)
  --max-rows <n>              per-source row limit (default 250000)
  --json                      machine-readable report on stdout
Exit codes: 0 done, 2 refused or identifiers need repair, 1 usage or storage error.`;

const REPAIR = {
  not_created: "Repair before the one-time import: in the legacy patients.json/visits.json, give each listed record an ID of letters, digits and . _ : - "
    + "(1-128 characters, starting with a letter or digit), update any visit patientId that refers to it, keep a copy of the original files, then run npm run migrate:legacy-json again.",
  present: "These records are already in the clinic datastore, so readiness stays unavailable. Changing a clinical identifier needs an approved, "
    + "lossless identifier mapping, which this tool does not apply. Escalate to the clinic administrator and release owner; do not edit the database by hand.",
};

let options;
try {
  options = parseArgs({
    allowPositionals: true,
    options: {
      "data-dir": { type: "string", default: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "memory") },
      "clinic-id": { type: "string" },
      "change-log": { type: "string", multiple: true, default: [] },
      "activity-export": { type: "string", multiple: true, default: [] },
      "batch-size": { type: "string" },
      "max-bytes": { type: "string" },
      "max-rows": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
} catch {
  console.error(USAGE);
  process.exit(1);
}
const { values, positionals } = options;
const [command] = positionals;
if (values.help || !["inventory", "dry-run", "apply", "check-ids"].includes(command) || positionals.length !== 1) {
  console.error(USAGE);
  process.exit(values.help ? 0 : 1);
}
const integer = (value, name) => {
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,15}$/.test(value)) { console.error(`${name} must be a positive integer`); process.exit(1); }
  return Number(value);
};
const limits = Object.fromEntries(Object.entries({
  batchSize: integer(values["batch-size"], "--batch-size"), maxBytes: integer(values["max-bytes"], "--max-bytes"), maxRows: integer(values["max-rows"], "--max-rows"),
}).filter(([, value]) => value !== undefined));

const dataDir = path.resolve(values["data-dir"]);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const out = (text) => process.stdout.write(`${text}\n`);

function printReport(report) {
  if (values.json) return out(JSON.stringify(report, null, 2));
  if (report.status === "refused") return out(`${command} refused (${report.code}): ${report.message}`);
  const { totals } = report;
  out(`${command} ${report.runId} for clinic ${report.clinicId}; comprehensive capture since ${report.coverageCutoff ?? "unknown"}`);
  for (const s of report.sources) {
    out(`  ${s.label} [${s.kind}] sha256=${s.sha256} bytes=${s.size} rows=${s.rowCount} accepted=${s.acceptedCount} rejected=${s.rejectedCount} duplicate=${s.duplicateCount} range=${s.first ?? "-"}..${s.last ?? "-"}`);
  }
  out(`totals: accepted ${totals.accepted} + rejected ${totals.rejected} + duplicate ${totals.duplicate} = total ${totals.total}`);
  out(`rejections: ${JSON.stringify(report.rejections)}  duplicates: ${JSON.stringify(report.duplicates)}`);
  for (const row of report.rejectedRows) out(`  rejected ${row.label} line ${row.line}: ${row.code}`);
  if (report.rejectedRowsTruncated) out("  (further rejected rows omitted; counts above are complete)");
  for (const gap of report.coverage.gaps) out(`gap ${gap.from ?? "start of history"} .. ${gap.to ?? "-"}: ${gap.reason}`);
  out(`uncertainty: ${report.coverage.uncertainty.join(", ") || "none"}`);
  if (report.summaryEventId) out(`run summary event ${report.summaryEventId}`);
  return undefined;
}

let code = 0;
try {
  if (command === "check-ids") {
    const report = await checkStoredIdentifiers({ store, dataDir });
    if (values.json) out(JSON.stringify(report, null, 2));
    const bad = Object.entries(report.collections).filter(([, c]) => c.count !== 0);
    if (!bad.length) {
      if (!values.json) out("All record identifiers are audit-referenceable.");
    } else {
      code = 2;
      if (!values.json) {
        for (const [name, c] of Object.entries(report.collections)) {
          if (c.unreadable) out(`${name}: collection could not be read as a JSON array`);
          else out(`${name}: ${c.count} record identifier(s) are not audit-referenceable${c.count ? ` at position(s) ${c.positions.join(", ")}` : ""}`);
        }
        out(`No identifier was changed. ${REPAIR[report.authority]}`);
      }
    }
  } else {
    if (!values["clinic-id"]) { console.error("--clinic-id is required"); process.exit(1); }
    const report = await runLegacyHistoryImport({
      store, dataDir, clinicId: values["clinic-id"], mode: command, changeLogs: values["change-log"].map((f) => path.resolve(f)),
      activityExports: values["activity-export"].map((f) => path.resolve(f)), limits,
    });
    printReport(report);
    if (report.status === "refused") code = 2;
  }
} catch (error) {
  // Storage and audit errors carry generic messages; anything else may hold a path, so only its code is shown.
  const safe = error?.expose === true || error?.name === "StorageError" ? error.message : "see the operator runbook";
  console.error(`legacy-history-import: ${command} failed (${error?.code ?? "error"}): ${safe}`);
  code = 1;
} finally {
  await store.close();
}
process.exit(code);
