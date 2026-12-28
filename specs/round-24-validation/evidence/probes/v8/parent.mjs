import { fork } from 'node:child_process';
fork(new URL('./child.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }).stderr.on('data', d => require_log(d));
function require_log(d) { (globalThis.e ??= []).push(String(d)); }
setTimeout(() => process.kill(process.pid, 'SIGKILL'), Number(process.env.KILL_MS));
