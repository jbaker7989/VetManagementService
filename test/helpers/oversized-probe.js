// #69 probe, run as `node --expose-gc test/helpers/oversized-probe.js <case>` by test/oversized-collections.test.js.
// Builds one oversized input (100,000 items), validates it the way that entry point does, and prints one JSON line:
// { rejected, issues, ms, heapGrowthBytes, gc }. Heap growth is measured after a full GC of the built input and
// before any GC of the validation's garbage, so it over-counts rather than hides an allocation burst.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { visitFields } from "../../lib/schema.js";
import { parseIntegrationProposal } from "../../lib/integrationProposals.js";
import { parseUpload } from "../../lib/intake.js";
import { createVetTools } from "../../lib/tools.js";

export const OVERSIZED = 100_000;
const many = (make) => Array.from({ length: OVERSIZED }, (_, i) => make(i));
const cost = (i) => ({ item: `Line ${i}`, amount: 1, type: "other" });
const medication = (i) => ({ name: `Drug ${i}`, dosage: "1 mg", frequency: "daily", route: "oral", instructions: "with food" });
const logEntry = (i) => ({ performedBy: "Tech", note: `Note ${i}` });
const Visit = z.object(visitFields);
const zodIssues = (result) => result.success ? [] : result.error.issues.map(({ code, path, maximum }) => ({ code, path, maximum }));

// Each case: build() returns the input; run(input) returns { rejected, issues }.
export const CASES = {
  "visit.costs": { build: () => ({ costs: many(cost) }), run: (input) => verdict(Visit.safeParse(input)) },
  "visit.medications": { build: () => ({ medications: many(medication) }), run: (input) => verdict(Visit.safeParse(input)) },
  "visit.treatmentLog": { build: () => ({ treatmentLog: many(logEntry) }), run: (input) => verdict(Visit.safeParse(input)) },
  "medication.extraLabelDeparture": {
    build: () => ({ medications: [{ ...medication(0), extraLabel: true, extraLabelDeparture: many(() => "dose") }] }),
    run: (input) => verdict(Visit.safeParse(input)),
  },
  // POST /api/integrations/proposals validates with this parser (lib/integrationProposals.js).
  "integration.upsert_visit.costs": {
    build: () => ({ tool: "upsert_visit", params: { costs: many(cost) } }),
    run: (input) => {
      try { parseIntegrationProposal(input); return { rejected: false, issues: [] }; }
      catch (error) { return { rejected: true, issues: error.issues?.map(({ code, path, maximum }) => ({ code, path, maximum })) ?? [] }; }
    },
  },
  // The pi agent validates tool calls against the converted JSON Schema, not zod (lib/tools.js fromShape).
  "pi.upsert_visit.treatmentLog": {
    build: () => ({ type: "toolCall", id: "call-69", name: "upsert_visit", arguments: { treatmentLog: many((i) => ({ note: `Note ${i}` })) } }),
    run: (call) => {
      const tool = createVetTools({}, async () => ({ approved: false }), "chat").find((t) => t.name === "upsert_visit");
      try { validateToolArguments(tool, call); return { rejected: false, issues: [] }; }
      catch (error) { return { rejected: true, issues: [{ code: "pi_validation", message: error.message.split("\n").slice(0, 2).join(" ") }] }; }
    },
  },
  // Upload rows are counted before any zod parse (lib/intake.js limitRows); 100,000 empty rows fit in 1 MB.
  "upload.rows": {
    build: () => JSON.stringify(many(() => ({}))),
    run: (content) => {
      try { parseUpload("rows.json", content); return { rejected: false, issues: [] }; }
      catch (error) { return { rejected: true, issues: [{ code: "upload_limit", message: error.message }] }; }
    },
  },
};

function verdict(result) {
  return { rejected: !result.success, issues: zodIssues(result) };
}

export function probe(name) {
  const entry = CASES[name];
  if (!entry) throw new Error(`unknown case ${name}`);
  const input = entry.build();
  global.gc?.();
  const before = process.memoryUsage().heapUsed;
  const started = performance.now();
  const outcome = entry.run(input);
  const ms = performance.now() - started;
  const heapGrowthBytes = process.memoryUsage().heapUsed - before;
  return { ...outcome, issues: outcome.issues.slice(0, 5), issueCount: outcome.issues.length, ms, heapGrowthBytes, gc: typeof global.gc === "function" };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(probe(process.argv[2]))}\n`);
}
