// Round 22 validation: #249 edge-case probes (controlled clock, synthetic session ids). Usage: node --expose-gc specs/round-22-validation/evidence/probe-249.mjs
import { createAudit } from '../../../lib/audit.js';
const mk = (opts) => { let t = 1_000_000; const lines = []; const a = createAudit({ sink: e => lines.push(e), now: () => t, ...opts }); return { a, lines, set: v => { t = v; }, get t() { return t; }, alerts: () => lines.filter(l => l.level === 'alert') }; };
const read = (h, s) => h.a.toolCall({ tool: 'list_patients', args: {}, sessionId: s });
const mut = (h, s) => h.a.toolCall({ tool: 'upsert_patient', args: {}, sessionId: s });
// 1. session exactly at the threshold when it is cap-evicted
{ const h = mk({ maxTrackedKeys: 2 }); for (let i = 0; i < 20; i++) read(h, 'A'); read(h, 'B'); read(h, 'C'); read(h, 'A');
  const ref = mk({}); for (let i = 0; i < 20; i++) read(ref, 'A'); read(ref, 'B'); read(ref, 'C'); read(ref, 'A');
  console.log('1 at-threshold evicted: alerts with cap 2 =', h.alerts().length, '; uncapped =', ref.alerts().length, '; capacity evictions =', h.a.trackerStats().evictions.capacity); }
// 2. cap 1, one session interleaving reads and mutations
{ const h = mk({ maxTrackedKeys: 1 }); for (let i = 0; i < 30; i++) { read(h, 'S'); mut(h, 'S'); }
  const ref = mk({}); for (let i = 0; i < 30; i++) { read(ref, 'S'); mut(ref, 'S'); }
  console.log('2 cap 1 interleaved kinds: alerts =', h.alerts().length, '; default cap =', ref.alerts().length, '; keys =', h.a.trackerStats().keys); }
// 3. clock backwards by one hour
{ const h = mk({ windowMs: 1000 }); for (let i = 0; i < 50; i++) read(h, `s${i}`); h.set(h.t - 3_600_000); for (let i = 50; i < 100; i++) read(h, `s${i}`);
  const st = h.a.trackerStats(); h.set(h.t + 2000); read(h, 'x'); const after = h.a.trackerStats();
  console.log('3 clock -1h: keys', st.keys, '-> after 2 s', after.keys, 'expired evictions', after.evictions.expired, 'maxVisited', after.maxVisitedPerCall);
  h.set(1_000_000 + 2000); for (let i = 0; i < 40; i++) h.a.sweepTracker(); console.log('3 clock restored: keys', h.a.trackerStats().keys); }
// 4. burst of 100,000 sessions
{ const h = mk({}); global.gc?.(); const before = process.memoryUsage().heapUsed; const t0 = performance.now(); let worst = 0;
  for (let i = 0; i < 100_000; i++) { const c0 = performance.now(); read(h, `burst-${i}`); worst = Math.max(worst, performance.now() - c0); if (i % 10 === 0) h.set(h.t + 1); }
  const st = h.a.trackerStats(); global.gc?.(); const heapMB = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  console.log('4 burst 100k: keys', st.keys, 'stamps', st.stamps, 'capacity', st.evictions.capacity, 'expired', st.evictions.expired, 'maxVisitedPerCall', st.maxVisitedPerCall, 'total ms', Math.round(performance.now() - t0), 'worst call ms', worst.toFixed(2), 'heap delta MB', heapMB.toFixed(1));
  h.set(h.t + 60_001); let calls = 0; while (h.a.trackerStats().keys > 1) { read(h, 'tail'); calls++; } console.log('4 drain after window: calls to drain', calls); }
// 5. sessionless calls share one key
{ const h = mk({}); for (let i = 0; i < 21; i++) read(h, undefined); console.log('5 21 sessionless reads from different callers: alerts =', h.alerts().length, 'keys', [...Array(1)].map(() => h.a.trackerStats().keys)[0]); }
