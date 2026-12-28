// Round 25 validation V3: the eval worker bundle's background build (lib/eval/workerBundle.js, buildInChild). It runs at
// a lower priority so a run's case workers keep the CPU, writes the bundle only while its parent is still connected, sends
// back the manifest (or null) and exits. It exits at once when its parent goes away. Usage: <directory> <file>.
import os from 'node:os';
import { BUILD_NICE, buildWorkerBundle } from './workerBundle.js';

try { os.setPriority(0, Math.max(os.getPriority(0), BUILD_NICE)); } catch { /* best effort */ }
process.on('disconnect', () => process.exit(0));
const [directory, file] = process.argv.slice(2);
let manifest = null;
try { manifest = await buildWorkerBundle({ directory, file, keep: () => Boolean(process.connected) }); } catch { manifest = null; }
if (process.connected) process.send({ manifest }, () => process.exit(0));
else process.exit(0);
