// #179 HA-03: one real process competing for scheduled work on a shared SQLite clinic file. Ticks the named job every
// intervalMs / 4 for `count` ticks and prints the interval slots it ran, as JSON. Synthetic data only.
// Usage: node ha03-tick-child.js <dataDir> <name> <intervalMs> <count>
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { createScheduler, checkEveryMs } from "../../lib/scheduledWork.js";

const [dataDir, name, intervalMs, count] = process.argv.slice(2);
const I = Number(intervalMs);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const scheduler = createScheduler({ authority: store.authority, clinicId: "north" });
const ran = [];
for (let i = 0; i < Number(count); i++) {
  const result = await scheduler.tick(name, I, async (claim) => { await scheduler.check(claim); ran.push(claim.expiresAt / I - 1); });
  if (!["ran", "skipped"].includes(result.status)) process.exit(2);
  await new Promise((resolve) => setTimeout(resolve, checkEveryMs(I)));
}
await store.close();
process.stdout.write(`${JSON.stringify({ ran })}\n`);
