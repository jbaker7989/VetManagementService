// #265 documented load profile: N CPU busy loops for a bounded time, then exit.
// Usage: node load-profile.mjs <hogs> <seconds>. Each hog exits on its own, so none can leak.
import { fork } from 'node:child_process';
const [mode, arg2, arg3] = process.argv.slice(2);
if (mode === '--hog') {
  const end = Date.now() + Number(arg2) * 1000;
  while (Date.now() < end) { /* busy */ }
  process.exit(0);
}
const hogs = Number(mode), seconds = Number(arg2);
const children = Array.from({ length: hogs }, () => fork(new URL(import.meta.url), ['--hog', String(seconds)], { stdio: 'ignore' }));
console.log(`load-profile: ${hogs} busy loops for ${seconds}s (pid ${process.pid})`);
process.on('SIGTERM', () => { for (const c of children) c.kill('SIGKILL'); process.exit(0); });
await Promise.all(children.map(c => new Promise(r => c.on('exit', r))));
