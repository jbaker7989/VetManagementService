// #249 reproduction (issue sequence): createAudit with a synthetic clock, a no-op sink and a 100 ms window; one
// find_patient diagnostic per unique synthetic session; the clock advances 101 ms after each call. The tracker map is
// found by instrumenting Map.prototype.set in this process (no production accessor is needed). Synthetic data only.
// Run: node specs/249-audit-tracker-eviction/evidence/reproduce.mjs
import { createAudit } from "../../../lib/audit.js";

const maps = new Set();
const originalSet = Map.prototype.set;
Map.prototype.set = function set(key, value) {
  if (typeof key === "string" && /^(read|mutation):/.test(key)) maps.add(this);
  return originalSet.call(this, key, value);
};
let clock = 1_000_000;
const windowMs = 100;
const audit = createAudit({ sink: () => {}, now: () => clock, windowMs });
for (let i = 0; i < 1000; i++) {
  audit.toolCall({ tool: "find_patient", args: { id: "x" }, sessionId: `syn-session-${i}`, source: "chat" });
  clock += 101;
}
Map.prototype.set = originalSet;
const [tracker] = maps;
const stamps = tracker ? [...tracker.values()].map((v) => (Array.isArray(v) ? v : v.stamps ?? [])) : [];
const live = stamps.filter((list) => list.some((t) => clock - t < windowMs)).length;
console.log(JSON.stringify({ trackerMaps: maps.size, keys: tracker?.size ?? 0, liveWindows: live }));
