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
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
export function bundleWanted({ replay, env = process.env } = {}) {
  const raw = env[BUNDLE_FLAG];
  if (raw !== undefined && raw !== '' && raw !== '0' && raw !== '1') throw new Error(`${BUNDLE_FLAG} must be 0 or 1`);
  return Boolean(replay) && raw !== '0';
}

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

// One bundle per run. script() resolves to { script, bundled }: the fresh bundle, rebuilt once more when it went corrupt
// or stale, or the worker's own source when no bundle can be had. Calls are serialised so concurrent spares share one
// check and one build. release()/releaseSync() remove the run's bundle directory. `parent()`, when given, resolves to
// the run's own temp directory to build in (the CLI's compile cache directory), so a CLI killed with SIGKILL leaves no
// more behind than before (docs/devops/eval-suite.md, Platform notes); otherwise the bundle gets its own
// `vetscribe-eval-bundle-*` directory in the system temp directory.
export function createWorkerBundle({ build = buildWorkerBundle, state = bundleState, source = WORKER_SOURCE, parent } = {}) {
  let directory = null;
  let manifest = null;
  let builds = 0;
  let unavailable = false;
  let released = false;
  let queue = Promise.resolve();
  const fallback = () => ({ script: source, bundled: false });
  const next = async () => {
    if (unavailable || released) return fallback();
    if (manifest && state(manifest) === 'fresh') return { script: manifest.script, bundled: true };
    if (builds >= MAX_BUILDS) { manifest = null; unavailable = true; return fallback(); }
    directory ??= parent ? mkdtempSync(path.join(await parent(), 'bundle-')) : mkdtempSync(path.join(os.tmpdir(), 'vetscribe-eval-bundle-'));
    if (released) { rmSync(directory, { recursive: true, force: true }); return fallback(); }
    builds++;
    manifest = await build({ directory, file: `worker-${builds}.mjs`, keep: () => !released });
    if (!manifest || state(manifest) !== 'fresh') { manifest = null; unavailable = true; return fallback(); }
    return { script: manifest.script, bundled: true };
  };
  return {
    script() { const pending = queue.then(next); queue = pending.catch(() => {}); return pending; },
    get builds() { return builds; },
    get directory() { return directory; },
    async release() { released = true; await queue; if (directory) await rm(directory, { recursive: true, force: true }); },
    releaseSync() { released = true; if (directory) try { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } catch { /* best effort */ } },
  };
}
