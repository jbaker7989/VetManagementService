// #265: summarise VET_EVAL_TIMINGS=1 stderr (stdin) into one line of stage totals. Numbers only.
import { parseTimings } from '../../../lib/eval/timings.js';
let text = ''; for await (const chunk of process.stdin) text += chunk;
const entries = parseTimings(text), cases = entries.filter(e => e.stage === 'case');
const at = stage => entries.find(e => e.stage === stage)?.elapsedMs;
const sum = key => cases.reduce((n, e) => n + (e[key] ?? 0), 0);
const total = sum('ms');
console.log(JSON.stringify({ cases: cases.length, modulesLoadedAtMs: at('modules-loaded'), casesLoadedAtMs: at('cases-loaded'), caseTotalMs: total,
  seedMs: sum('seedMs'), workerMs: sum('workerMs'), workerLoadMs: sum('workerLoadMs'), workerLoadShare: +(sum('workerLoadMs') / total).toFixed(2),
  slowestCaseMs: Math.max(...cases.map(e => e.ms)), scoredAtMs: at('scored'), reportWrittenAtMs: at('report-written'), doneAtMs: at('done') }));
