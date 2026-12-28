// #297: a one-file bundle of the eval case worker's module graph for replay runs, so a worker resolves, reads and links
// one module instead of ~2,300 (lib/tools.js and the agent SDK it imports). It is built from the same sources by esbuild
// (a dev dependency) once per run into a fresh directory in the system temp directory, never into the repository, and
// removed with the run. No source file changes, so clinicalBehaviorDigest() is unchanged, and every case still gets its
// own single-use worker process (lib/eval/workerPool.js).
//
// What the bundle evaluates: every first-party module and every package module the worker reaches, except the parts of
// @earendil-works/pi-coding-agent that nothing uses. The replay path needs only its `defineTool` (an identity function);
// the package declares no `sideEffects`, so it is tree-shaken as side-effect free. The live-path modules the worker
// imports dynamically (lib/agentSession.js and friends) stay external, and the bundle is only ever used for replay.
//
// It never silently runs old or broken code: before each fork the bundle's own hash and every input's size and mtime are
// checked; a corrupt or stale bundle is rebuilt, and when no bundle can be built (no esbuild, a build error or warning,
// an input the bundle cannot represent) the worker starts from its sources as before.
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONCURRENT_REPLAYS, MEMORY_SHARE, REPLAY_BASE_RSS_MB, WORKER_RSS_MB, hostResources } from './workerPool.js';

export const BUNDLE_FLAG = 'VET_EVAL_BUNDLE';
// A run whose sources keep changing stops rebuilding and starts its workers from source.
export const MAX_BUILDS = 3;
export const WORKER_SOURCE = fileURLToPath(new URL('./worker.js', import.meta.url));
// The worker's live-path dynamic imports: never reached by a replay case, so they stay out of the bundle.
export const LIVE_ONLY_IMPORTS = Object.freeze(['../agentSession.js', '../agents/failoverSession.js', './synthetic.js']);
const TREE_SHAKEN_PACKAGE = '@earendil-works/pi-coding-agent';
const META = Object.freeze({ 'import.meta.url': '__vetEvalMetaUrl', 'import.meta.dirname': '__vetEvalMetaDirname', 'import.meta.filename': '__vetEvalMetaFilename' });
// Module-relative lookups a one-file bundle cannot keep for a module that is not rewritten (import.meta.url, .dirname
// and .filename are rewritten to the module's own source location).
const UNSUPPORTED = /\b__dirname\b|\b__filename\b|\bimport\.meta\.resolve\b|\brequire\.resolve\b|\bcreateRequire\b/;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// '' or unset: bundle replay runs; '0' turns it off; '1' is the default spelled out. Live and synthetic runs never use it.
// PR #330 CI: `wait` is a test seam (test/eval-worker-bundle-e2e.test.js): the run waits for its bundle before its
// first fork, so every worker is bundled and a measurement does not depend on the build's timing.
export function bundleWanted({ replay, env = process.env } = {}) {
  const raw = env[BUNDLE_FLAG];
  if (raw !== undefined && raw !== '' && raw !== '0' && raw !== '1' && raw !== 'wait') throw new Error(`${BUNDLE_FLAG} must be 0 or 1`);
  return Boolean(replay) && raw !== '0';
}
export function bundleWaits({ env = process.env } = {}) { return env[BUNDLE_FLAG] === 'wait'; }

const signature = stat => ({ size: stat.size, mtimeMs: stat.mtimeMs });

// 'missing' (nothing built), 'corrupt' (the bundle file is unreadable or not the bytes that were built), 'stale' (an input
// changed, moved or went away since the build) or 'fresh'. Only a fresh bundle is ever forked.
export function bundleState(manifest, { stat = statSync, read = readFileSync } = {}) {
  if (!manifest) return 'missing';
  try { if (sha256(read(manifest.script)) !== manifest.sha256) return 'corrupt'; } catch { return 'corrupt'; }
  for (const [file, recorded] of Object.entries(manifest.inputs)) {
    let current;
    try { current = signature(stat(file)); } catch { return 'stale'; }
    if (current.size !== recorded.size || current.mtimeMs !== recorded.mtimeMs) return 'stale';
  }
  return 'fresh';
}

// The bundled inputs (absolute paths) whose module-relative lookups the bundle could not keep, given each input's source.
export function unsupportedInputs(sources) {
  return Object.entries(sources).filter(([, source]) => UNSUPPORTED.test(source)).map(([file]) => file).sort();
}

// The source an ESM module is bundled from: its own location is pinned in module-scoped variables that `define` points
// import.meta.url, .dirname and .filename at (esbuild renames them per module), after any hashbang line.
export function withOwnLocation(file, source) {
  if (!/\bimport\.meta\b/.test(source)) return source;
  const prefix = `var ${META['import.meta.url']} = ${JSON.stringify(pathToFileURL(file).href)}, ${META['import.meta.dirname']} = ${JSON.stringify(path.dirname(file))}, ${META['import.meta.filename']} = ${JSON.stringify(file)};\n`;
  if (!source.startsWith('#!')) return prefix + source;
  const end = source.indexOf('\n') + 1 || source.length;
  return `${source.slice(0, end)}${end === source.length ? '\n' : ''}${prefix}${source.slice(end)}`;
}

const isWithinPackage = (file, name) => file.split(path.sep).join('/').includes(`/node_modules/${name}/`);

// Builds the bundle into `directory` as `file`. Resolves to a manifest { script, sha256, inputs } or null when no
// faithful bundle can be built. `load` gives the esbuild module (a dev dependency: absent from a production install).
// esbuild returns the output in memory and this process writes it, only while `keep()` is true, so nothing writes into a
// run's directory after an interrupted run removed it.
export async function buildWorkerBundle({ directory, file = 'worker.mjs', entry = WORKER_SOURCE, load = () => import('esbuild'), keep = () => true } = {}) {
  let esbuild;
  try { esbuild = await load(); } catch { return null; }
  const sources = {};
  const plugin = { name: 'vetscribe-eval-worker', setup(build) {
    build.onResolve({ filter: /.*/ }, async args => {
      if (args.pluginData?.vetscribe) return undefined;
      if (args.kind === 'dynamic-import' && path.resolve(args.importer) === path.resolve(entry) && LIVE_ONLY_IMPORTS.includes(args.path)) {
        return { path: pathToFileURL(path.resolve(path.dirname(args.importer), args.path)).href, external: true };
      }
      const fromPackage = args.path === TREE_SHAKEN_PACKAGE || (args.path.startsWith('.') && isWithinPackage(args.importer, TREE_SHAKEN_PACKAGE));
      if (!fromPackage) return undefined;
      const resolved = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { vetscribe: true } });
      return resolved.errors.length ? undefined : { ...resolved, sideEffects: false };
    });
    build.onLoad({ filter: /\.[cm]?js$/ }, args => {
      const source = readFileSync(args.path, 'utf8');
      sources[args.path] = source;
      return { contents: withOwnLocation(args.path, source), loader: 'js', resolveDir: path.dirname(args.path) };
    });
  } };
  const outfile = path.join(directory, file);
  try {
    const result = await esbuild.build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node24',
      write: false, metafile: true, logLevel: 'silent', plugins: [plugin], define: META, legalComments: 'none',
      // CommonJS modules in the graph require Node built-ins; give them a real require.
      banner: { js: "import { createRequire as __vetEvalCreateRequire } from 'node:module'; const require = __vetEvalCreateRequire(import.meta.url);" } });
    if (result.errors.length || result.warnings.length || result.outputFiles.length !== 1) return null;
    const [output] = Object.values(result.metafile.outputs);
    const used = Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([input]) => path.resolve(input));
    // A rewritten module keeps its own location; any other module-relative lookup in a used module refuses the bundle.
    const unrewritten = Object.fromEntries(used.filter(input => sources[input] !== undefined)
      .map(input => [input, sources[input].replace(/\bimport\.meta\.(?:url|dirname|filename)\b/g, '')]));
    if (unsupportedInputs(unrewritten).length) return null;
    const inputs = {};
    for (const input of Object.keys(result.metafile.inputs)) inputs[path.resolve(input)] = signature(statSync(path.resolve(input)));
    if (!keep()) return null;
    const [{ contents }] = result.outputFiles;
    writeFileSync(outfile, contents, { flag: 'wx' });
    return { script: outfile, sha256: sha256(contents), inputs };
  } catch {
    return null;
  } finally {
    await esbuild.stop?.();
  }
}

// Round 25 validation V3/V4: the build runs in the background, in its own lower-priority child process, and never delays
// a fork. Until a verified bundle is ready every fork (spares included) starts from source; a spare already loading from
// source is used as it is. A build that fails, times out, or would not fit the run's memory share ends the run on source.
export const BUILD_TIMEOUT_MS = 120000;
// Niceness of the build process (and the esbuild service it starts): it takes idle CPU, not the running case's.
export const BUILD_NICE = 10;
// The build's peak resident memory (esbuild's service, measured at 0.48-0.58 GB; specs/round-25-validation/logs/memory.log).
export const BUILD_RSS_MB = 600;
// The closed outcomes a run's `bundle` timing line may carry (lib/eval/timings.js); never a path.
// `cancelled`: the run ended (or was interrupted) while its build was still running (PR #330 CI).
export const BUNDLE_OUTCOMES = Object.freeze(['ready', 'failed', 'timeout', 'memory', 'stale', 'cancelled']);
export const BUILD_SCRIPT = fileURLToPath(new URL('./workerBundleBuild.js', import.meta.url));
const MiB = 1024 ** 2;

// V4: the build counts in #298's budget. It runs beside the CLI and the source workers forked until it is ready (the
// running case and `depth` spares), so each of the concurrent replays needs room for all of them inside its share of
// memory. An unknown memory figure allows the build.
export function buildFits({ memory } = {}, depth = 0) {
  if (!Number.isFinite(memory) || memory <= 0) return true;
  const workers = (Math.max(0, Number(depth) || 0) + 1) * WORKER_RSS_MB;
  return memory * MEMORY_SHARE / CONCURRENT_REPLAYS / MiB >= REPLAY_BASE_RSS_MB + BUILD_RSS_MB + workers;
}

// The default build: lib/eval/workerBundleBuild.js in a forked child, which lowers its own priority, writes the bundle
// and sends back its manifest (or null). Aborting `signal` kills it at once; it also exits when this process goes away.
export function buildInChild({ directory, file, signal, nice = BUILD_NICE, script = BUILD_SCRIPT }) {
  return new Promise(resolve => {
    let child;
    try { child = fork(script, [directory, file, String(nice)], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }); } catch { resolve(null); return; }
    let manifest = null;
    child.on('message', message => { if (message && typeof message === 'object' && 'manifest' in message) manifest = message.manifest ?? null; });
    child.on('error', () => {});
    child.once('exit', () => resolve(manifest));
    const kill = () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    if (signal?.aborted) kill(); else signal?.addEventListener('abort', kill, { once: true });
  });
}

// One bundle per run. start() begins the build in the background; script() never waits for it and resolves to
// { script, bundled }: the verified bundle when one is ready and fresh, otherwise the worker's own source (a bundle
// found corrupt or stale is rebuilt in the background, at most MAX_BUILDS times). ready() settles when the current
// build does. `onSettle({ outcome, ms })` reports the run's one closed outcome (BUNDLE_OUTCOMES) exactly once, when
// the run ends (release or releaseSync): `cancelled` when its build was still running then (PR #330 CI). `nice` is the
// build's niceness (0 when the run waits for it).
// release()/releaseSync() stop a running build and remove the run's bundle directory. `parent()`, when given, resolves
// to the run's own temp directory to build in (the CLI's compile cache directory), so a CLI killed with SIGKILL leaves no
// more behind than before (docs/devops/eval-suite.md, Platform notes); otherwise the bundle gets its own
// `vetscribe-eval-bundle-*` directory in the system temp directory.
export function createWorkerBundle({ build = buildInChild, state = bundleState, source = WORKER_SOURCE, parent, timeoutMs = BUILD_TIMEOUT_MS,
  resources = hostResources, depth = 0, nice = BUILD_NICE, onSettle } = {}) {
  let directory = null;
  let manifest = null;
  let builds = 0;
  let outcome = null; // set once the run is on source for good
  let released = false;
  let building = null;
  let controller = null;
  const begun = performance.now();
  let settledMs = null; // when the outcome was reached (ready, failed, timeout, memory or stale)
  let reported = false;
  const report = () => {
    if (reported) return;
    reported = true;
    const result = outcome ?? (manifest ? 'ready' : 'cancelled');
    try { onSettle?.({ outcome: result, ms: settledMs ?? performance.now() - begun }); } catch { /* timings only */ }
  };
  const stop = result => { outcome = result; manifest = null; settledMs = performance.now() - begun; };
  const fallback = () => ({ script: source, bundled: false });
  const begin = () => {
    if (building || outcome || released || manifest) return;
    if (builds >= MAX_BUILDS) { stop('stale'); return; }
    if (builds === 0 && !buildFits(resources(), depth)) { stop('memory'); return; }
    const n = ++builds;
    controller = new AbortController();
    const { signal } = controller;
    building = (async () => {
      let timer;
      try {
        if (!directory) {
          const base = parent ? await parent() : os.tmpdir();
          const created = mkdtempSync(path.join(base, parent ? 'bundle-' : 'vetscribe-eval-bundle-'));
          if (released) { rmSync(created, { recursive: true, force: true }); return; }
          directory = created;
        }
        const timedOut = new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
        const result = await Promise.race([build({ directory, file: `worker-${n}.mjs`, signal, nice, keep: () => !released && !signal.aborted }), timedOut]);
        if (released) return;
        if (result === 'timeout') { controller.abort(); stop('timeout'); return; }
        if (!result || state(result) !== 'fresh') { stop('failed'); return; }
        manifest = result;
        settledMs ??= performance.now() - begun;
      } catch {
        if (!released) stop('failed');
      } finally {
        clearTimeout(timer);
        building = null;
      }
    })();
  };
  return {
    start() { begin(); },
    script() {
      begin();
      if (manifest && !released) {
        if (state(manifest) === 'fresh') return Promise.resolve({ script: manifest.script, bundled: true });
        manifest = null;
        begin(); // rebuild in the background; this fork starts from source
      }
      return Promise.resolve(fallback());
    },
    ready() { return building ?? Promise.resolve(); },
    get builds() { return builds; },
    get directory() { return directory; },
    get outcome() { return outcome ?? (manifest ? 'ready' : null); },
    async release() { released = true; controller?.abort(); await building; report(); if (directory) await rm(directory, { recursive: true, force: true }); },
    releaseSync() {
      released = true;
      controller?.abort();
      report();
      if (directory) try { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } catch { /* best effort */ }
    },
  };
}
