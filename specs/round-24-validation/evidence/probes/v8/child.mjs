// Busy "module loading" while the parent is SIGKILLed, then worker.js's startup sequence.
import { appendFileSync } from 'node:fs';
const log = m => appendFileSync(process.env.LOG, `${m}\n`);
await new Promise(r => setTimeout(r, Number(process.env.ASYNC_MS)));  // async loading (event loop runs)
const end = Date.now() + Number(process.env.SYNC_MS); while (Date.now() < end) {}  // sync evaluation
process.on('exit', c => log(`exit ${c}`));
log(`connected-at-check ${process.connected}`);
if (!process.connected) { log('orphaned-at-check'); process.exit(0); }
process.send({ ready: 1 });
process.once('disconnect', () => { log('disconnect-handler (cleanup)'); process.exit(0); });
