// #237 reproduction on r21/plan: production collector, real SQLite clinic authority, one controllable healthy binding read.
import { collectOperationalGauges, renderExposition } from "../../../lib/metrics.js";
import { createTempStore } from "../../../test/helpers/app.js";
const temp = await createTempStore();
const inflight = new Map();
let release; let calls = 0;
const gate = new Promise((r) => { release = r; });
const binding = () => { calls += 1; return gate; };
const opts = { authority: temp.store.authority, timeoutMs: 2000, inflight, binding };
const first = collectOperationalGauges(opts);   // 1. scrape A starts; the healthy binding read is held
const second = collectOperationalGauges(opts);  // 2. scrape B starts while A's binding read is in flight
const b = renderExposition(await second);       // 3. B answers without waiting for the read
release();                                      // 4. the binding read succeeds (no error anywhere)
const a = renderExposition(await first);
const pick = (t) => t.split("\n").filter((l) => /^vet_metrics_source_up\{source="clinic_binding"\}|^vet_approval_queue_depth |^vet_agent_jobs\{state="queued"\}/.test(l));
console.log("binding calls:", calls);
console.log("scrape B (overlapping):", pick(b));
console.log("scrape A (owner):     ", pick(a));
await temp.close();
