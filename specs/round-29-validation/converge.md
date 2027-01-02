# Round 29 independent validation: #304, #305 and #306

**Validator:** Claude (independent of the Codex developers). **Branch:** `r29/integration`. **Date:** 2027-01-01 (host time, EST).

## Verdict

| Bug | Verdict | Summary |
| --- | --- | --- |
| #304 | **Accept** | One shared nginx-style tokeniser: `#` starts a comment only at the start of a token and outside quotes, and `\"`, `\'` and `\\` escapes are handled. `off` is refused anywhere in `proxy_next_upstream`, and there must be exactly one `proxy_next_upstream_tries` of 2 or 3. It behaves the same on mawk, BusyBox, gawk and BSD awk under dash. The shipped base renders byte for byte as before. Both mutations go red at all three test levels. |
| #305 | **Accept** | Each location whose `proxy_pass` targets the literal `http://vet_replicas` must have exactly one retry include directly inside it. An include at server level, inside an `if`, or in a location that doesn't proxy is refused, which matches `clarify.md`. A nested location counts its own include, and a `proxy_pass` inside an `if` or `limit_except` counts for its location. The global-count mutation goes red at all three levels. |
| #306 | **Accept** | The real paths of the agent directory and of `agent.json` must both be inside `realpath(agent-home)`, or the load is refused with `outside_home` through the #279 diagnostic. On Linux the opened descriptor is also checked through `/proc/self/fd`. Links that stay inside the home, and a home reached through a link, still work. The mutation goes red on macOS and on Linux. |

No blocker or important findings. Two nits to file (V1 and V2), one accepted limitation (V3), and two flakes (V4 is new, V5 is #242).

## Merge record

| Step | Command | Result |
| --- | --- | --- |
| Base | `git checkout -b r29/integration r29/plan` | `1713a47` |
| 1 | `git merge --no-ff r29/304-305-proxy-render` (`b61612f`: #304, then #305) | `61c2655`, clean |
| 2 | `git merge --no-ff r29/306-registry-outside-home` (`608aeea`) | `38b564f`, clean |
| 3a | `git fetch origin && git merge --no-ff origin/main` | `origin/main` was still `6f7f931`: "Already up to date" |
| 3b | Fetched again before writing this report: `origin/main` had moved to `237ae98` (round 28, PR #370). `git merge --no-ff origin/main` | `8aa49ab`, clean. **No conflicts.** Round 28 touches only `lib/audit.js`, `agent-home/mcp/*`, `.env.example`, its own tests, specs and docs. None of these overlap with round 29's files. |

The full suites ran on `38b564f`. After step 3b, the full PostgreSQL `npm test`, the audit gate, `git diff --check`, actionlint and the digests were run again on `8aa49ab` (rows 14 to 17). Round 28's own validation covered its suites.

## Commands and counts

Node v24.20.0 on macOS, with 10 CPUs. PostgreSQL was a throwaway `postgres:16` (16.15) container on a random `127.0.0.1` port, with a password from `openssl rand -hex 16` kept only in the scratchpad. TLS was on: `-c ssl=on -c ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem -c ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key`, as in round 28. `VET_PG_TEST_URL` and `VET_PG_TEST_CONTAINER` were both set. Every long run used `caffeinate -ims timeout <s>`. The Docker VM clock matched the host before and after each PostgreSQL run. Each container was removed afterwards.

| # | Command | SHA | Result | tests / pass / fail / cancelled / skipped | Time |
| --- | --- | --- | --- | --- | --- |
| 1 | `npm ci` | 38b564f | pass | 245 packages | 3 s |
| 2 | `caffeinate -ims timeout 1800 npm test` (no PostgreSQL) | 38b564f | **pass** | 2403 / 2273 / 0 / 0 / 130 | 225 s |
| 3 | the same with PostgreSQL + TLS, **run 1** | 38b564f | **pass** | 2519 / 2518 / 0 / 0 / 1 | 243 s |
| 4 | the same, **run 2 under 8 busy loops** (`node -e 'for(;;){}'` ×8; load average 32 at the end) | 38b564f | 2 load flakes (V4, V5) | 2519 / 2516 / 2 / 0 / 1 | 278 s |
| 4′ | rerun of both: `node --test test/ha04-replica-chat-e2e.test.js test/ha03-scheduled-work-e2e.test.js` | 38b564f | pass | 3 / 3 / 0 / 0 / 0 | — |
| 5 | `npm run test:storage-guard` with PostgreSQL | 38b564f | **pass**; storage write check passed (249,140 records) | 2519 / 2518 / 0 / 0 / 1 | 253 s |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | 38b564f | **pass** | 36 cases, capture 100 %, safety 100 % | 5 s |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | 38b564f | **pass** | 24 cases, citation fidelity 24/24 | 1 s |
| 8 | `QA_CHROME=".../Google Chrome" npm run test:browser` | 38b564f | **pass** | 71 / 71 / 0 / 0 / 0 | 23 s |
| 9 | `npm run test:docker` in a `git archive HEAD` extract with `git init`, a snapshot commit and its own `npm ci` | 38b564f | **pass** | 33 / 33 / 0 / 0 / 0 | 227 s |
| 10 | `npm run test:archive` with PostgreSQL | 38b564f | **pass** | 19 / 19 / 0 / 0 / 0 | 23 s |
| 11 | `node scripts/audit-gate.js` | 38b564f | **pass** | no unallowlisted high or critical advisories | — |
| 12 | `git diff --check r29/plan...HEAD` | 38b564f | **pass** | no output | — |
| 13 | `actionlint` (1.7.12) | 38b564f | **pass** | no output | — |
| 14 | `caffeinate -ims timeout 1800 npm test` with a new PostgreSQL + TLS container | **8aa49ab** | **pass** | 2536 / 2535 / 0 / 0 / 1 | 242 s |
| 15 | `node scripts/audit-gate.js` | 8aa49ab | **pass** | — | — |
| 16 | `git diff --check r29/plan...HEAD` | 8aa49ab | **pass** | no output | — |
| 17 | `actionlint` | 8aa49ab | **pass** | no output | — |

The skipped test in the PostgreSQL runs is the opt-in `251 end-to-end: case 29 passes under the documented load profile`, which needs `VET_EVAL_LOAD_LOOPS`.

**#251 under load:** `29 end-to-end: CLI replays every golden case` took 36.8 s in run 1 and 34.1 s under the 8 busy loops. `251 end-to-end: the replay CLI uses spare workers forked ahead of their cases` took 15.7 s and 16.3 s. That is in line with round 28's 37.7 s and 34.7 s, far below the 180 s outer timeout in #251's original report.

### Extra portability and platform runs

| Command | Result |
| --- | --- |
| `node:24-slim` + `busybox` + `gawk` image (dash is `/bin/sh`). `node --test test/ha05-proxy-retry-include-unit.test.js test/ha05-proxy-retry-include-integration.test.js`, with `awk` on `PATH` set to mawk 1.3.4, BusyBox 1.35.0 awk and GNU awk 5.2.1 in turn | 46 / 46 on each. The developer ran only the integration file under the three awks. The first try failed 1 test on each awk because `docker-compose.replicas.yml` wasn't mounted. |
| The same three awks, plus macOS BSD awk 20200816: `r29/plan`'s script and the integrated script render the shipped `deploy/replicas-proxy.conf` + `replicas-retry-managed.conf`, then a CRLF copy of the base | **byte-identical** in all 8 comparisons (`cksum 2236460039 4237` for LF). `git diff r29/plan HEAD -- deploy/replicas-proxy.conf deploy/replicas-control.conf deploy/replicas-retry*.conf` is empty. |
| The edge-probe script (below) under dash with each of the four awks | identical results on all four |
| `node --test test/registry-startup-diagnostic.test.js` in `node:24-slim` (Linux, real `/proc/self/fd`) | 20 / 20 |

## Behaviour digests

| | `main` 6f7f931 | `r29/integration` 38b564f and 8aa49ab |
| --- | --- | --- |
| `clinicalBehaviorDigest()` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |
| `rxBehaviorDigest()` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` |

`clinicalBehaviorFiles()` has 13 entries and `rxBehaviorFiles()` 32, for 39 unique inputs. `git diff --name-only 6f7f931 HEAD -- <those 39>` is empty. **`lib/agents/registry.js` is not a digest input**, and neither is `deploy/replicas-proxy-start.sh`.

## Mutation checks

Each mutation was applied to its own `git archive HEAD` copy in the scratchpad and never committed. The proxy mutations ran `test/ha05-proxy-retry-include-{unit,integration,e2e}.test.js` (56 tests, with the Docker-backed e2e). The registry mutations ran `test/registry-startup-diagnostic.test.js` (20 tests) on macOS and in Linux Docker.

| Bug | Mutation | Result | Tests that went red |
| --- | --- | --- | --- |
| #304 | Comment stripping back to `index(code, "#")` before the scan | **red**: 8 fail | 4 unit AC1 (hash in double quotes, in single quotes, and after each escaped quote), integration AC1 (multiline quoted hash), **e2e AC1** (Compose proxy refuses `non_idempotent` after a quoted hash), plus 2 #305 nesting tests that use a quoted `#` |
| #304 | Accept `off` (drop `if (condition == "off") off = 1`) | **red**: 6 fail | 3 unit AC2 (`off` alone, mixed, quoted uppercase), integration AC2, **e2e AC2** (Compose proxy refuses `off`) |
| #304 | Accept unlimited tries (`/^0*[23]$/` becomes `/^[0-9]+$/`) | **red**: 8 fail | unit AC2 for tries 0, 1 and 4, integration AC2, **e2e AC2** (Compose proxy refuses unlimited tries) |
| #305 | One global include count (`total++`, then `total != 1` in `END`) in place of the per-location check | **red**: 15 fail | 7 unit, 3 integration and **3 e2e** (`nginx -T` policy in each location, and the Compose proxy stops with 0 or 2 includes in location 2) |
| #306 | Remove the real-path checks: both `inside(home, realpath)` checks and the `/proc/self/fd` check | **red** on macOS (12 fail) and on Linux (12 fail) | unit (the escaping cases are refused before definition I/O, and the Linux descriptor is closed before reading), integration (file, directory and parent links), **e2e** (both link shapes through `node server.js`), and the #279 reason-table test |
| #306 | Remove only the two real-path checks and keep `/proc` | **red** on macOS (11 fail). **Red on Linux (3 fail)**, but only the mocked unit test fails there | On Linux the procfs descriptor check alone still refuses every real outside link at the integration and e2e levels. That shows the descriptor check works as a real second line. |

## Points judged

**#304 tokeniser.**
- The scanner follows nginx's own `ngx_conf_read_token`:
  - `#` starts a comment only at the start of a token and outside quotes, so `a#b` is one word, as it is in nginx;
  - a quote opens a string only at the start of a token;
  - a `}` inside a word stays in the word;
  - a `{` right after `$` belongs to `${var}`;
  - `\t`, `\r` and `\n` escapes are translated, and other escapes are kept as `\x`.
- The quote state carries across lines, so a multiline string is handled, and an unterminated quote fails in `END`. The `non_idempotent` check runs on each line's code before any comment, including text inside quotes. That is conservative.
- It uses only POSIX awk: `substr`, `index`, `tolower`, `"\047"`, `delete arr[i]` and `/dev/stderr`. It behaves the same on all four awks.

**#304 retry check.**
- `off` is refused case-insensitively in any argument, including quoted and multiline forms.
- Exactly one `proxy_next_upstream_tries` is required, with a single argument matching `^0*[23]$`. `02` and `"3"` are accepted; nginx's `ngx_atoi` parses both as 2 and 3, so that is correct.
- `http_503` must be an argument of the same statement. A comment or another statement doesn't count.

**#305 per-location rule** (from `clarify.md`).
- The include must sit directly in the proxying location. An include in a non-proxying location, at server level, or in an `if` is refused. Refusing the `if` case is correct, because `proxy_next_upstream` isn't valid in `if` context.
- A nested location must carry its own include, and a parent include is refused because the parent doesn't proxy. That is stricter than nginx's inheritance, but it is unambiguous, and the shipped base has no nesting.
- A `proxy_pass` to another upstream doesn't count, and adding the include there is refused.
- Diagnostics name the location number and its opening line.

**#306.**
- Symlinks inside the home are allowed: relative file links, relative directory links, an `agents/` parent linked within the home, and a home reached through one or two link hops.
- Check-then-read: the descriptor is opened with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` on the resolved path, and the checks run on the opened descriptor:
  - `fstat().isFile()` refuses FIFOs and directories;
  - on Linux, `readlink("/proc/self/fd/N")` must be inside the home;
  - the file is read through the descriptor, not by path.
- On macOS a parent directory swapped between `realpath` and `open` is still possible. It needs concurrent host write access, and it is documented in `clarify.md` (V3). On Linux the descriptor check closes it, which the second mutation above confirms.
- The diagnostic carries only `agents/<id>/agent.json` (or `agents/<id>` for `unexpected_entry`), never the target path.

## Edge-case probes

Two scratchpad scripts drove the real `render` mode and the real `loadAgentRegistry` on synthetic files.

**#304 and #305** (72 cases; 68 behave as expected and 4 are the gaps in V1; identical on dash with mawk, BusyBox, gawk and BSD awk):

| Probe | Observed |
| --- | --- |
| The AC1 line; a single-quoted `#`; `"a\"#"; … non_idempotent` (escaped quote) | refused, naming `non_idempotent` and the second `proxy_next_upstream` |
| An unterminated `"` or `'` in the retry file | refused: `unterminated quoted string` |
| An unterminated quote in the base | refused. It swallows text up to the next `"`, so the reason given is a structural one, such as `retry include is outside any location` |
| `#` at line start (`# proxy_next_upstream off;`; a commented include) | treated as a comment: accepted, or refused for the missing include |
| CRLF retry file, CRLF base, CRLF with a quoted `#` | handled the same as LF |
| `a#b` in the middle of a word (nginx doesn't treat it as a comment) | not treated as a comment, so a later `non_idempotent` is caught |
| Backslash at the end of a line | the next line still gets checked (`non_idempotent` refused) |
| `off`, `OFF`, `"off"`, `off` on a continuation line | refused |
| tries `0 1 4 2.5 x -2 +2 "2 3" "" 0x2 9999999999999999999999`; a missing or duplicate tries line | refused |
| tries `2 3 02 "3" '2'` | accepted |
| Two proxying locations with 1/1, 1/0 and 1/2 includes | accept, refuse `location 2 … (found 0)`, refuse `(found 2)` |
| Nested location, inner proxies: with its own include / without / only the parent has it | accept / refuse / refuse both |
| `proxy_pass` inside an `if` with the include in the location; without it; the include inside the `if` | accept / refuse / refuse (`must be directly inside the location`) |
| `location` inside an `if` (invalid nginx) | its own location without an include: refused |
| `proxy_pass http://other_pool` with or without the include | the include is refused; without it, accepted |
| `limit_except GET { proxy_pass … }` with the include in the location | accepted |
| `"}{"` inside quotes, `${host}`, a one-line location, a `}` glued to `;` | accepted correctly |
| `"http://vet_replicas"` quoted, `HTTP://VET_REPLICAS/x`, a URI suffix, a second `server` block | all treated as proxying and refused without an include |
| Extra `}`, an unclosed block, a globbed include | refused |
| **`proxy_pass http://$t` (variable target)** | **accepted with no include** (V1) |
| `proxy_pass https://vet_replicas`, `http://vet_replicas:80`, `grpc_pass grpc://vet_replicas` | accepted with no include. These can't silently downgrade the retry policy: nginx rejects `:80` against an `upstream` block ("may not have port"), and the replicas speak plain HTTP/1.1, so `https` or `grpc` fails every request. Noted in V1. |

**#306** (18 cases; identical on macOS and Linux):

| Probe | Observed |
| --- | --- |
| Home reached through an absolute link; through a two-hop relative link chain | loaded |
| Directory link loop (`example -> example`); two-link loop | `unreadable` |
| Relative file link escaping with `../../../`; relative directory link escaping | `outside_home` |
| Dangling directory link; dangling file link; `agent.json` is a directory; `agent.json` is a FIFO | `unreadable` (the FIFO doesn't block, because of `O_NONBLOCK`) |
| Sibling directory with the home's name as a prefix (`agent-home-evil`) | `outside_home`. `inside()` compares with a trailing separator. |
| `agent.json` reached through an outside link in an intermediate component (`agent.json -> sub/agent.json`, with `sub` outside) | `outside_home` |
| `agents/example -> ..` (the home root) | `outside_home`. The directory equals the home, so it isn't strictly inside it. A harmless choice of reason. |
| Directory link to a file, inside or outside the home | `unexpected_entry` at `agents/example` |
| `agents/` linked to a directory inside the home | loaded |
| `agent.json` hard-linked to an outside file | loaded. A path check can't see a hard link, and making one needs host write access (V3). |
| **Symlinked `agent-home`, then `readAgentInstructions("clinic")`** | the registry loads, but **`readAgentInstructions` throws** `instruction file AGENTS.md is missing or outside agent-home`. The same happens on `r29/plan` (V2). |

## Findings

| ID | Severity | Bug | Evidence | Fixed here / to file | Proposed issue |
| --- | --- | --- | --- | --- | --- |
| V1 | Nit (host files only; the developer's low finding) | #305 | A location with `set $t vet_replicas; proxy_pass http://$t;` renders with no retry include. nginx resolves the variable to the `upstream` block at run time, so that location silently gets nginx's default retry policy, with no `http_503`. An `include` of any other file can carry a `proxy_pass` the render never reads. AC1 names the literal `proxy_pass http://vet_replicas`, so this doesn't break an AC. The script header doesn't say that these fall outside the check. `https://`, `:80` and `grpc_pass` fail closed (see the probes). | **To file**, with the documentation as part of it | **Replica proxy render: refuse variable `proxy_pass` targets and unmanaged includes in the managed base.** AC1: in the managed base, the render refuses a `proxy_pass` whose target contains a `$` variable, and any `include` other than the pool and retry includes. The diagnostic names the location and line. AC2: the script header and `docs/devops` say which shapes the static check covers. AC3: the shipped `deploy/replicas-proxy.conf` still renders byte for byte, and `replicas-control.conf` is unaffected. AC4: unit, integration (three awks) and e2e coverage. |
| V2 | Nit (predates this round; host layout only; fails closed) | #306-adjacent | `readAgentInstructions()` calls `instructionPath(AGENT_HOME, file)` with the unresolved `AGENT_HOME`, while `loadAgentRegistry` uses `realpathSync(agentHome)`. When `agent-home` is a symlink, the registry loads, as #306's clarify intends, but the first agent turn fails with `instruction file … is missing or outside agent-home`. Reproduced on `r29/integration` and on `r29/plan` in a copied tree. | **To file** | **Agent instructions: resolve agent-home once, so a symlinked home that passes the registry also serves instructions.** AC1: `readAgentInstructions` and `loadAgentRegistry` use the same canonical home. AC2: with `agent-home` reached through a symlink, a turn reads its instruction files, and a file outside the canonical home is still refused. AC3: unit, integration and e2e coverage. |
| V3 | Nit (accepted limitation, documented) | #306 | On macOS and other non-procfs hosts, a parent directory swapped between `realpathSync` and `openSync` can redirect the open. Node has no `F_GETPATH`. A hard-linked `agent.json` can't be detected by path. Both need concurrent host write access, and the round plan accepts that. On Linux the descriptor check catches the swap (see the mutation table). | No action (documented in `specs/306-registry-outside-home/clarify.md`) | — |
| V4 | Flake (new; not caused by this round) | — | In the run under 8 busy loops (load average 32), `HA-04 e2e (PostgreSQL + nginx): a replica is killed mid-conversation…` got nginx `502 Bad Gateway` for the follow-up chat where it expects `409 SESSION_BUSY` (`test/ha04-replica-chat-e2e.test.js:193`). It passed on an isolated rerun, and in runs 3, 5 and 14. The test builds its config through `test/helpers/nginxHostRoute.js` from the unchanged `deploy/replicas-proxy.conf`. It doesn't use the start script that #304 and #305 changed. This is near #316 (lease and TTL timing above load 40), but it's a different assertion. | **To file** | **Flaky test: HA-04 replica-kill chat e2e gets 502 instead of 409 under CPU load.** AC1: find out whether the 502 comes from the surviving replica missing nginx's connect or read timeout under load, or from both tries failing, and bound the fixture's timing so the busy reply is deterministic. AC2: the test passes 5 of 5 under 8 busy loops. AC3: unit, integration and e2e coverage per the constitution. |
| V5 | Flake (already filed) | — | #242 (the HA-03 e2e shutdown `recordCount`) failed only in the run under 8 busy loops (run 4), and passed on its rerun. It passed in runs 3, 5 and 14. Round 28 saw it in 3 of 3 runs. | Existing #242 | Add this evidence to #242: 1 of 4 full PostgreSQL runs, the loaded one. |

No finding is a blocker or important, so no fixes or tests were added on `r29/integration`. The only commit past the merges is this report.
