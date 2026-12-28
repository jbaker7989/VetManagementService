# #297 clarify

## Q1. Is the claimed mechanism real?

Yes (`evidence/repro.log`). On `r25/plan` the replay CLI's median `workerBootMs` was 497 ms (36 cases, default pre-warm 4,
compile cache on). Importing `lib/tools.js` alone takes ~337 ms, of which `@earendil-works/pi-coding-agent` is ~257 ms. A CPU
profile of that import (417 ms) puts ~82 ms in module top-level evaluation and the rest in the loader: compiling and
instantiating each `ModuleWrap`, `open`/`stat`/`readFile` per module, resolution, URL handling and GC. The worker graph is
2,929 modules, and `lib/tools.js` uses one symbol from the SDK: `defineTool`, an identity function.

## Q2. Which option? (all measured on this 10-CPU shared host, same compile cache, interleaved)

| Option | Median `workerBootMs` | Result |
| --- | ---: | --- |
| Baseline (source) | 381 ms (prototype run), 367 ms (`evidence/characterize.log`) | - |
| (a) lazy `import()` of `lib/tools.js` in the worker | not built | Rejected on analysis: a replay case needs `createSessionTools` before its first step, so the import only moves after `ready`. `workerBootMs` would fall without the case's critical path changing. |
| (b) startup snapshot | not built | `node --build-snapshot` needs one CommonJS entry, so it needs (c) first, then a CJS conversion of an ESM SDK. (c) already met the target. `module.enableCompileCache()` is already in use in both rows. |
| (c1) esbuild bundle of the worker graph, everything evaluated | 188 ms (0.49x), 10.9 MB | Only just halves. All loader cost goes; every module still evaluates. |
| **(c2) bundle with the pi SDK tree-shaken to what is used** | **53 ms (0.14x)**, 1.5 MB | **Chosen.** 534 of the 2,929 modules end up in the output. |
| (d) reuse workers | - | Forbidden by AC1 (changes the isolation). |

The two complete CLI replay runs at the same time on a loaded host gave bundled 90 ms against source 490 ms (e2e test).
Another loaded pair gave 190 ms against 1,582 ms.

## Q3. Is tree-shaking the SDK a behaviour change?

No source file changes, so `clinicalBehaviorDigest()` is the same by construction. The SDK has no `sideEffects` field in
its `package.json`. The bundle treats only that package's own files as side-effect free. esbuild then drops the modules
whose exports nothing uses. Those are the SDK's session, TUI, provider and extension machinery, which the replay path never
calls. What runs in replay is the same code: `defineTool` (identity), plus every first-party module, typebox, zod and the
MCP schema helper, all of which are evaluated normally. The evidence is that the scored report hash (everything except
`date` and tool durations) is identical to a source run in both the e2e test and `evidence/report-hash.log`. Live and
synthetic runs never use the bundle, because they need the full SDK.

## Q4. What can a one-file bundle not represent, and what then?

- `import.meta.url`, `.dirname` and `.filename`: each ESM module's own location is pinned in module-scoped variables. `define` points these expressions at the variables, so the rewrite is AST-aware and leaves strings alone. Seven first-party modules use this, to find `agent-home`.
- `__dirname`, `__filename`, `require.resolve`, `createRequire` and `import.meta.resolve` in a module that ends up in the output: the build is refused, and workers start from source. The same happens for any esbuild error or warning, such as a non-literal `import()`. None occur today. This guards future SDK updates.
- The worker's live-only dynamic imports (`../agentSession.js`, `../agents/failoverSession.js`, `./synthetic.js`) stay external, as absolute file URLs, and are never reached in replay.

## Q5. Where does it live, and when is it rebuilt?

One bundle per run, inside the run's compile cache directory (`vetscribe-eval-cache-*`). Without a compile cache of
its own, for example when the caller set `NODE_COMPILE_CACHE`, it goes in `os.tmpdir()/vetscribe-eval-bundle-*`.
Putting it in the cache directory keeps #292's documented SIGKILL leftovers unchanged, which the existing #292 e2e test
enforces: it caught a separate bundle directory in the first green run. The bundle is removed by `close()` and by
`abortSync()` (Ctrl-C or SIGTERM). esbuild returns the output in memory and this process writes it, so nothing writes after an interrupted run
removed the directory. Before every fork, the parent checks the bundle's SHA-256 and every input's size and mtime, which
takes ~16 ms. A corrupt or stale bundle is rebuilt into a new file name, up to `MAX_BUILDS` (3) per run, and after that the
workers start from source. No esbuild (a production install), a refused build or `VET_EVAL_BUNDLE=0` also means source.
A build takes ~1.5 s, once per replay run.

## Q6. Dev dependency

`esbuild` 0.28.2 was already installed as a dependency of `tsx`. It is now declared as an exact devDependency, so the
eval does not lean on another tool's transitive dependency. `package-lock.json` changes by one line, and the audit gate
passes (`evidence/gates.log`).

## Q7. Memory (input to #298)

RSS of a ready worker: **source 181 MB, bundle 84 MB** (median of 15, `evidence/characterize.log`). Pre-warmed replay
workers now use about 85 MB each. #298's documented 185 MB per worker applies to source workers: live and synthetic runs,
and `VET_EVAL_BUNDLE=0`.

## Q8. AC2 (CPU quota)

Not run here: the brief excludes the Docker suites, and this host is shared with other workers (load average 12 to 59).
The validator's command is in `converge.md`.
