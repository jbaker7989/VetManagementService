// #40: armed traps for SYNTHETIC eval workers. Imported first by lib/eval/worker.js, so when the parent marks the
// worker synthetic (argv flag, see below) every network primitive throws and is counted, and every file access
// under the parent's real home (outside the checkout and the worker's isolated HOME) is counted, before pi or any
// project module loads. Live sentinels prove the traps are armed. The parent also strips credentials and points
// HOME / PI_CODING_AGENT_DIR at an empty per-case directory (lib/eval/runner.js); this module is the proof.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const state = { armed: false, sentinel: null, networkAttempts: 0, realHomeReads: 0, checkoutContextReads: 0, realHome: null, allowed: [], gitDirs: [] };
// pi's DefaultResourceLoader probes these names in EVERY ancestor of the agent cwd and reads git worktree metadata
// (lib/agentSession.js keeps pi's ancestor context files). Those probes are counted separately as
// checkoutContextReads so they stay visible; any other access under the real home is a realHomeRead and fails.
const CONTEXT_NAMES = new Set(['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']);
const ancestors = (() => { const out = []; for (let dir = ROOT; ; dir = path.dirname(dir)) { out.push(dir); if (path.dirname(dir) === dir) return out; } })();
function gitDirectories() {
  const dirs = [];
  try {
    const dotGit = path.join(ROOT, '.git');
    const stat = fs.lstatSync(dotGit);
    if (stat.isDirectory()) return [dotGit];
    const gitdir = path.resolve(ROOT, /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim() ?? '');
    dirs.push(gitdir);
    const common = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim();
    if (common) dirs.push(path.resolve(gitdir, common));
  } catch { /* not a git checkout */ }
  return dirs;
}
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

function blocked() { state.networkAttempts++; throw new Error('Network disabled in synthetic eval worker'); }
function observe(p) {
  if (!state.realHome) return;
  let abs;
  try { abs = path.resolve(p instanceof URL ? fileURLToPath(p) : typeof p === 'string' ? p : Buffer.isBuffer(p) ? p.toString() : ''); } catch { return; }
  if (!abs || !inside(abs, state.realHome) || state.allowed.some(dir => inside(abs, dir))) return;
  if ((CONTEXT_NAMES.has(path.basename(abs)) && ancestors.includes(path.dirname(abs))) || state.gitDirs.some(dir => inside(abs, dir) || abs === path.dirname(dir))) state.checkoutContextReads++;
  else state.realHomeReads++;
}

export function armSyntheticGuard({ realHome } = {}) {
  state.realHome = typeof realHome === 'string' && path.isAbsolute(realHome) ? path.resolve(realHome) : null;
  const home = path.resolve(os.homedir());
  // The worker's HOME counts as allowed only when it really is isolated (not the real home or one of its ancestors).
  const isolated = state.realHome && !inside(state.realHome, home) ? [home] : [];
  state.allowed = [ROOT, ...isolated, ...(process.env.VET_DATA_DIR ? [path.resolve(process.env.VET_DATA_DIR)] : [])];
  if (state.armed) return guardReport();
  state.gitDirs = gitDirectories(); // read before the fs traps are installed
  net.Socket.prototype.connect = blocked;
  net.connect = net.createConnection = blocked;
  tls.connect = blocked;
  http.request = http.get = blocked;
  https.request = https.get = blocked;
  dns.lookup = dns.resolve = dns.resolve4 = dns.resolve6 = blocked;
  dns.promises.lookup = dns.promises.resolve = blocked;
  globalThis.fetch = async () => blocked();
  for (const name of ['readFileSync', 'readFile', 'existsSync', 'statSync', 'stat', 'lstatSync', 'lstat', 'openSync', 'open', 'readdirSync', 'readdir', 'accessSync', 'access', 'createReadStream', 'realpathSync', 'realpath']) {
    const original = fs[name];
    if (typeof original === 'function') fs[name] = function guarded(p, ...rest) { observe(p); return original.call(this, p, ...rest); };
  }
  for (const name of ['readFile', 'stat', 'lstat', 'open', 'readdir', 'access', 'realpath']) {
    const original = fsp[name];
    if (typeof original === 'function') fsp[name] = function guarded(p, ...rest) { observe(p); return original.call(this, p, ...rest); };
  }
  syncBuiltinESMExports();
  // Sentinels: a live network call must be refused by the trap itself; the counters start after them.
  let sentinel = 'not_blocked';
  try { net.connect(9, '127.0.0.1'); } catch { sentinel = 'blocked'; }
  try { http.request('http://127.0.0.1:9/'); sentinel = 'not_blocked'; } catch { /* still blocked */ }
  state.sentinel = sentinel;
  state.networkAttempts = 0;
  state.armed = true;
  return guardReport();
}

export function guardReport() {
  const home = path.resolve(os.homedir());
  const dataDir = process.env.VET_DATA_DIR ? path.resolve(process.env.VET_DATA_DIR) : null;
  return { isolatedHome: Boolean(state.realHome && dataDir && !inside(state.realHome, home) && inside(home, dataDir)), armed: state.armed, sentinel: state.sentinel, networkAttempts: state.networkAttempts, realHomeReads: state.realHomeReads, checkoutContextReads: state.checkoutContextReads };
}

// The runner forks synthetic workers with argv [SYNTHETIC_GUARD_FLAG, <parent home>]; argv (unlike an environment
// variable) cannot be inherited from the operator's shell, and it is visible before any other module loads.
export const SYNTHETIC_GUARD_FLAG = '--vet-eval-synthetic-guard';
const flag = process.argv.indexOf(SYNTHETIC_GUARD_FLAG);
if (flag !== -1) armSyntheticGuard({ realHome: process.argv[flag + 1] });
