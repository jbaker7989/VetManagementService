# Round 23 independent validation (Claude)

**Branch:** `r23/integration`, from `r23/plan` (`a8b3a3e`).
**Items:** #286, #277 and #279.
**Integrated head before validation fixes:** `7a4bf9f`.
**Head after validation fixes:** `71b1138` (V1 fix `2a55058`, then a whitespace-only log fix), plus this record.

**Verdicts:**
- **#286:** accept. Nits V2 to V4 are below.
- **#277:** accept. Nit V7 is below, and V8 is the round 20 merge note.
- **#279:** accept, now that V1 is fixed on this branch. V1 was a red `npm test`, which the developer's targeted gates didn't run. Nits V5 and V6 are below.

## Merge record

Each branch was merged with `git merge --no-ff`, in the plan's order. There were no conflicts. Git auto-merged `docs/devops/production-runbook.md`, which all three branches edit. I read the merged section: #286's retry-include sentence sits in the "Staff stay signed in" paragraph. #277's "Rollout lock and stale-lock steps" subsection replaces the old one-line `rmdir` advice and follows the smoke-driver block. #279's row is in the troubleshooting table. Both behaviours are kept, and nothing is duplicated.

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r23/286-proxy-retry-include` | `738c3a6` | `cf5d28b` | none |
| 2 | `r23/277-drain-lock` | `1980dd7` | `54cac58` | none (runbook auto-merged) |
| 3 | `r23/279-registry-startup-diagnostic` | `2b2d8fc` | `7a4bf9f` | none (runbook auto-merged) |

Validation commits on top:
- `2a55058`: V1. This adds the reviewed inventory entry for `lib/agents/registry.js:module:SCHEMA_FIELDS:Set`, with `evidence/v1-red.log` and `evidence/v1-green.log`. The red test is the existing `storage-completeness` inventory test, which failed in the full suite.
- `71b1138`: strips trailing whitespace from those two logs so that `git diff --check` is clean.

## Commands and counts

**Environment:**
- macOS with 10 cores and Node v24.20.0.
- Other sessions were running on the host. The load average reached 50 during run 2.
- **PostgreSQL:** a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port.
  - The password came from `openssl rand -hex 16`. It was kept in a mode-600 scratch file outside the repository, never committed, and deleted at the end.
  - TLS was enabled with CI's `ALTER SYSTEM` steps, and `pg_stat_ssl` confirmed it.
  - The container was removed afterwards.
- **Load:** 8 busy loops from `specs/265-eval-replay-load/evidence/load-profile.mjs`.
- **Output:** summary lines are in [evidence/gates.log](evidence/gates.log).

| # | Command | SHA | Tests | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `7a4bf9f` | | | | | Pass: 245 packages added, 0 vulnerabilities (3 s) |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | `7a4bf9f` | 1960 | 1905 | **1** | 54 | **Fail (145 s):** `AC2 unit: lib and server module state matches the reviewed Map and Set inventory` flagged `lib/agents/registry.js:module:SCHEMA_FIELDS:Set` (V1). This is a real defect, not a flake. It was fixed in `2a55058` before run 3. |
| 3 | `VET_PG_TEST_URL=… npm test`, quiet (load average 12 to 11) | `2a55058` | 2064 | 2063 | 0 | 1 | Pass (153 s). Case 29 took 30.5 s |
| 4 | `VET_PG_TEST_URL=… npm test`, 8 busy loops (load average 10 rising to 32) | `2a55058` | 2064 | 2063 | 0 | 1 | Pass (182 s). Case 29 took 36.9 s |
| 5 | `VET_PG_TEST_URL=… npm run test:storage-guard` | `2a55058` | 2064 | 2063 | 0 | 1 | Pass (163 s). Storage write check passed (85737 records) |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `2a55058` | 36 cases | 36 | 0 | | PASS: capture 100.00%, safety 100.00% (7 s) |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `2a55058` | 24 cases | 24 | 0 | | PASS: every Rx count passed (under 1 s) |
| 8 | `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | `2a55058` | 64 | 64 | 0 | 0 | Pass (27 s) |
| 9 | `npm run test:docker` | `2a55058` | 31 | 31 | 0 | 0 | Pass (195 s). Includes `HA-05 AC1–AC3` (`ha05-rolling-deploy`: roll, scale and rollback through the new lock, 37.5 s) and `#277 AC1/AC2 e2e` (14.8 s) |
| 10 | `VET_PG_TEST_URL=… npm run test:archive` | `2a55058` | 19 | 19 | 0 | 0 | Pass (22 s) |
| 11 | `node scripts/audit-gate.js` | `2a55058` | | | | | PASS: no unallowlisted high or critical advisories |
| 12 | `git diff --check r23/plan...HEAD` | `71b1138` | | | | | Clean. At `2a55058` it flagged trailing whitespace in V1's own logs, which `71b1138` fixed |
| 13 | `actionlint` | `2a55058` | | | | | Clean |

**Notes on the runs:**
- **Skips.** The 54 skips in run 2 are the PostgreSQL-only tests plus #251's opt-in load test. The single skip in the PostgreSQL runs is that opt-in load test (`VET_EVAL_LOAD_LOOPS`).
- **Docker tests in `npm test`.** All 22 of the round's new tests ran and passed in runs 3 and 4, none skipped. That includes #286's three Docker-backed e2e tests in `test/ha05-proxy-retry-include-e2e.test.js`, which run `nginx -T` on the rendered config in the real proxy service.
- **No suite reruns.** Run 2 isn't repeated because runs 3 to 5 are a superset of it on the fixed head, and they show 0 failures.
- **#251's speed-up.** Case 29 took 30.5 s quiet and 36.9 s under 8 busy loops. Round 22 measured 37.3 s and 42.9 s on `6a1981b`. That isn't a controlled comparison, because the background load differed. Both are far inside the 170 s deadline.

## Behaviour digests

The digests were computed with `clinicalBehaviorDigest()` and `rxBehaviorDigest()`, with `main` in a detached worktree. Neither digest changed, as expected. `lib/agents/registry.js` is not a digest input.

| Digest | `main` `d668d31` | `7a4bf9f` and `71b1138` |
| --- | --- | --- |
| Clinical | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | same |
| Rx | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` | same |

## Mutation checks

Each mutation was applied to the working tree at `71b1138`, run against the item's non-Docker tests, and reverted with `git checkout`. Nothing was committed.

| Item | Mutation | Command | Result |
| --- | --- | --- | --- |
| #286 | The `r23/plan` exact-whitespace awk retry rewrite, exposed through `render` mode, with the `r23/plan` inline-directive base | `node --test test/ha05-proxy-retry-include-{unit,integration}.test.js` | **Red:** 4 of 6 fail, including `reformatted bases … still render the managed retry policy`. Run directly on a tab-indented base, the mutated render exits 0 and keeps `proxy_next_upstream error timeout;` and `tries 2`: the silent failure #286 reports |
| #277 (a) | No holder record or message: the plain `mkdir` / `rmdir` lock | `node --test test/drain-lock-{unit,integration}.test.js` | **Red:** 5 of 9 fail, including both concurrent-drain tests (the loser printed `Acquire rollout lock … failed`) and the SIGKILL test |
| #277 (b) | Release without the ownership check (`rm -f holder; rmdir`) | same | **Red:** 1 of 9 fails: `release leaves a lock another command now holds` |
| #279 | The raw rethrow `Agent registry <id>/agent.json: <message>` with `{ cause }` | `node --test test/registry-startup-diagnostic.test.js test/agent-registry.test.js` | **Red:** 4 of 7 fail: the integration test, both e2e tests (server and MCP server) and the updated `55 unit AC1/2` |

## Points the brief asked me to judge

- **#279's changed #55 assertions: justified, and they don't weaken coverage.** The old assertions matched values quoted from the broken file (`bash`, `missing.md`, `outside`, `directory.*example`, `extra`), and AC1 forbids exactly those. Each case now asserts the closed reason, the exact field path and the fixed message prefix, and that every string from the patch is absent. That is stricter than a loose regex. The only detail lost is that `{ extra: true }` no longer names `extra`. That key comes from the file, so leaving it out is what AC1 requires. The #55 e2e test still proves that the server refuses to start, now through the reviewed line.
- **#279's module-level `process.exit(1)`: acceptable.**
  - It fires only for an `AgentRegistryError`. Any other error keeps its stack.
  - Tests import the valid shipped registry, and fixtures call `loadAgentRegistry({ agentHome })`, which still throws.
  - The MCP server's start was probed by the e2e test: exit 1 with the same line.
  - `scripts/eval.js` and the CLIs get the same line. The runbook row says so.
  - One trade-off remains: no importer can catch the exit. This is recorded as a design note, not a defect.
- **#279's symlinked `agent.json` outside agent-home:** confirmed. It is still read (V5, pre-existing). A dangling symlink is reported as `unreadable`.
- **#279 reports only the first failure:** confirmed (V6).
- **#277: Ctrl-C and SIGKILL leave the lock in place.** This is by design and documented. The integration test SIGKILLs a holder, then checks the refusal names that holder and that the runbook's steps clear it.
- **#277 has no `--break-lock`.** The plan made it optional, so its absence is acceptable. The manual steps are documented and tested.
- **#286: the pool anchor needs `{` on the same line.** Confirmed. A base with `upstream vet_replicas` and `{` on the next line fails loudly, and no output is written. AC1's "fail loudly" clause covers this.
- **#286: a `#` inside a quoted string is read as a comment start.** Confirmed. A directive later on the same line is hidden from the checks (V2).
- **#286: `replicas-proxy.conf` and `replicas-control.conf` both include the retry file.** Confirmed: `replicas-proxy.conf:79` and `replicas-control.conf:25`.
- **#286: no `non_idempotent`.** `git grep non_idempotent` finds it only in comments, docs, test assertions and the start script's refusal messages. It is in no active directive.

## Edge-case probes

| Item | Probe | Result |
| --- | --- | --- |
| #277 | Stale lock after SIGKILL | Lock kept and holder named. The runbook steps clear it (integration test). Pass |
| #277 | `rollback` during a `drain` | Serialised by the four-command concurrency test. The loser names the winner. Pass |
| #277 | Lock left with no holder (an old version, or killed between `mkdir` and the write) | `holder not recorded`, with the runbook steps. Pass |
| #277 | Odd characters in the lock record (newline or ANSI in host, `;` in command, a 300-character host, string or negative pid, bad `since`, extra `password` field, non-JSON, `null`) | Each is `holder record unreadable` or the validated fields only. The extra field is never echoed. Pass. `since: "1"` is shown as `since 1`: harmless |
| #279 | Empty file | `invalid_json`. Pass |
| #279 | 10 MB file (valid JSON with a canary key; and invalid JSON) | `schema at id` and `invalid_json`. No canary. Pass |
| #279 | Symlinked `agent.json` outside agent-home | Read and accepted (V5, pre-existing) |
| #279 | Dangling symlink; permission 000; a directory named `agent.json` | `unreadable` in each case. Pass |
| #279 | Unknown top-level key | `schema` with no path. No key echoed. Pass |
| #279 | Directory name with a newline or RTL override | Rendered as `?`, on one line. The directory name is a path, not file contents. Pass |
| #279 | MCP server start | Exit 1, one line (e2e test). Pass |
| #286 | CRLF on the base and the retry file | Renders. CRs are kept, and nginx accepts them (`tabs-crlf` e2e under `nginx -T`). Pass |
| #286 | A retry directive (with `non_idempotent`) inside a comment | Ignored. Pass |
| #286 | Retry include commented out | Fails loudly (`found 0`). Pass |
| #286 | Two `location` blocks, each including the retry file | Refused (`found 2`) (V4) |
| #286 | Two `location` blocks, only one including it | Renders. The second location uses nginx's defaults, with no `http_503` (V4) |
| #286 | `add_header X "a#b"; proxy_next_upstream … non_idempotent;` on one line | Renders, and the `non_idempotent` guard is bypassed (V2) |
| #286 | Retry file with `proxy_next_upstream off http_503;` and `proxy_next_upstream_tries 0;` | Accepted (V3) |
| #286 | `nginx -t` / `nginx -T` on the rendered config | Done by the Docker-backed e2e tests in runs 3 and 4. Pass |

## Round 20 overlap (#182 and #275, Codex)

I made a trial merge with `git merge-tree` of `r23/integration` and `r20/182-migration-compat` (`9988ead`). It wasn't merged.
- **Code.** `scripts/rolling-deploy.js`, `deploy/replicas-proxy.conf` and `deploy/replicas-control.conf` auto-merge. #286's render accepts round 20's merged `replicas-proxy.conf`, with its maintenance `if` and `@vet_updating` location.
- **Runbook.** `docs/devops/production-runbook.md` has one textual conflict.
- **Semantics (V8).** These are notes for whichever round merges second:
  1. Round 20's `checkReleaseSchema` parses JSON from the `compose run` schema probe. #277's `test/helpers/fake-rollout-docker.js` returns empty stdout for `run`, so #277's `roll` and `rollback` unit and integration tests will fail after the merge. The fix is for the fake to print `{"protocol":0,"pending":[]}`.
  2. Round 20's `scripts/db-cutover.js` takes the same `roll.lock` with plain `mkdir` and `rmdir`, and its runbook says to remove "the empty lock directory". Mutual exclusion still holds. But a rollout refused by a cutover-held lock reports `holder not recorded`, and a stale lock that a rollout left behind isn't empty. The cutover should use #277's holder-record acquire and release, and its runbook should point to #277's stale-lock steps.

## Findings

| ID | Severity | Bug | Evidence | Fixed here or to file | Proposed issue title and ACs |
| --- | --- | --- | --- | --- | --- |
| V1 | Important | #279 | Run 2: `storage-completeness` `AC2 unit` flagged `lib/agents/registry.js:module:SCHEMA_FIELDS:Set`, so CI would be red. The developer ran targeted tests only | **Fixed here** (`2a55058`). It is reviewed as a static schema-field vocabulary. Red and green logs are in `evidence/` | — |
| V2 | Nit | #286 | A `#` inside a quoted nginx string hides a later directive on the same line from the start script's checks, including the `non_idempotent` guard. Reachable only by editing `deploy/replicas-proxy.conf` | To file | **Replica proxy render treats `#` inside quoted strings as a comment.** AC1: the render ignores `#` inside single- or double-quoted strings when it strips comments. AC2: a unit test with `add_header X "a#b"; proxy_next_upstream … non_idempotent;` fails loudly |
| V3 | Nit | #286 | The retry-file check accepts `proxy_next_upstream off http_503;` and `proxy_next_upstream_tries 0;` (unlimited). Host-file edit only | To file, or merge with V2 | **Replica retry policy check accepts `off` and unlimited tries.** AC1: the start script refuses a retry file whose `proxy_next_upstream` names `off`, or whose `proxy_next_upstream_tries` isn't an integer from 2 to 3. AC2: unit tests for each refusal |
| V4 | Nit | #286 | The base must include the retry file exactly once. A second proxying `location` either is refused (two includes) or silently uses nginx's defaults, with no `http_503` (no include). Host-file edit only | To file | **Replica proxy render should require the retry include in every proxying location.** AC1: each `location` with `proxy_pass http://vet_replicas` includes the retry file exactly once, and the render fails loudly otherwise. AC2: tests with two locations, one and two includes |
| V5 | Nit (pre-existing) | #279 | A symlinked `agent.json` or agent directory pointing outside `agent-home` is read. Instruction files are confined, but definitions aren't | To file | **Agent registry follows symlinked definitions outside agent-home.** AC1: a definition file or agent directory whose real path is outside `agent-home` is refused with reason `outside_home`. AC2: unit and integration tests with a symlinked `agent.json` and a symlinked directory |
| V6 | Nit | #279 | Only the first failing check is reported, so several broken fields take one restart each | To file (low value) | **Agent registry diagnostic reports only the first failure.** AC1: the start-up diagnostic lists every failing file and reason (bounded, value-free) before exiting. AC2: a test with two malformed files gets both lines and exit 1 |
| V7 | Nit | #277 | A host name outside `[A-Za-z0-9_.-]` makes every refusal say `holder record unreadable`. If writing the holder fails (`\|\| true`), the command runs with an unrecorded lock, then leaves the lock in place at release (`foreign`). Both refuse safely, and the runbook covers them | No issue needed. Mention it when closing #277 | — |
| V8 | Note | #277 / round 20 | Trial merge with `r20/182-migration-compat` (`9988ead`). See "Round 20 overlap" | For whichever round merges second | Not a separate issue. Carry it in the round 20 or 23 merge: (1) the fake docker prints the schema-probe JSON; (2) `db-cutover.js` uses #277's holder-record lock, and its runbook points to the stale-lock steps |

## AC coverage

| Item | AC | Unit | Integration | E2E | Met |
| --- | --- | --- | --- | --- | --- |
| #286 | AC1: own include, or a loud failure | `unit AC1` (include and Compose mount; the script refuses with a message and no output) | `integration AC1/AC3` (shapes it cannot vouch for fail loudly) | `e2e AC1/AC3` (a base without the include stops the proxy with the message) | Yes |
| #286 | AC2: effective values, and no `non_idempotent` | `unit AC2` | `integration AC2/AC3` | `e2e AC2` (`nginx -T` of the running Compose proxy) | Yes |
| #286 | AC3: a reformatted base still works, or fails loudly | | `integration AC2/AC3` (tabs, two spaces, deep indent, blank lines, CRLF, trailing blanks) | `e2e AC3` (tabs and CRLF under real nginx) | Yes |
| #277 | AC1: concurrent commands refused with a clear message, by a lock in the proxy | `unit` ×6 (order, release on success and failure, held-lock message, record without secrets, hostile record, runbook) | `integration AC1` ×2 (four commands serialised; SIGKILL and the stale-lock steps) | `e2e AC1/AC2` (Docker replica stack) and `HA-05` (roll and rollback through the lock) | Yes |
| #277 | AC2: two drains at once, exactly one goes ahead | | `integration AC2` | `e2e AC1/AC2` | Yes |
| #279 | AC1: one reviewed diagnostic (file, reason, exit code); no stack, no contents | `unit AC1` | `integration AC1` (all 12 reasons, with a canary) | `e2e AC1/AC2` (server) and `e2e AC1` (MCP server) | Yes. The exit code is the process status, 1, documented in the runbook row |
| #279 | AC2: a test starts `server.js` with a malformed registry and checks the exit code and stderr | | | `e2e AC1/AC2`, plus the updated `55 e2e AC2` | Yes |
