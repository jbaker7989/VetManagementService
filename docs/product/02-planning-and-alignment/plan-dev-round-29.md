# VetScribe development plan for round 29

**Base:** `origin/main` at `6f7f931`
**Scope:** three bug stories, in priority order
**Estimate:** 3 points
**Developers:** Codex, working in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which does all GitHub work.

This is the second of three bug rounds (28, 29 and 30) requested on 2027-01-01. The way bugs were chosen and excluded is the same as in round 28; see `plan-dev-round-28.md`, "How the bugs were chosen". Round 29 works on different files from round 28, so the two rounds run at the same time.

| Order | Issue | Priority | Points | Working area | Developer |
| ---: | --- | --- | ---: | --- | --- |
| 1 | [#304](https://github.com/jbaker7989/VetManagementService/issues/304) Replica proxy render misreads `#` inside quoted strings and accepts unsafe retry values | P2 | 1 | `deploy/replicas-proxy-start.sh` (the comment stripping and the retry check) | A |
| 2 | [#305](https://github.com/jbaker7989/VetManagementService/issues/305) Replica proxy render should require the retry include in every proxying location | P2 | 1 | `deploy/replicas-proxy-start.sh` (the include check) | A, after #304 |
| 3 | [#306](https://github.com/jbaker7989/VetManagementService/issues/306) Agent registry follows symlinked definitions outside agent-home | P2 | 1 | `lib/agents/registry.js` (`loadAgentRegistry`) | B |

**#304 and #305 both change the awk render in `deploy/replicas-proxy-start.sh`,** so one developer, A, does them on one branch in order: `r29/304-305-proxy-render`. Each gets its own spec folder and its own commits.

**#306 (developer B)** changes only the registry's loader.

## Workflow and handoff

The workflow is the same as round 28 ("Workflow and handoff" and "Rules for every worker"):
- **Prove the bug first** on `r29/plan`.
- **Write the Spec Kit artefacts:** `spec.md` with the ACs verbatim and given IDs, a short `clarify.md`, `plan.md`, `tasks.md` and `converge.md`.
- **Work test first:** a red commit before the fix, with `red.log` and `green.log`.
- **Run targeted gates only:**
  - your new and changed test files, plus the existing tests of the modules you touch;
  - the audit gate, and `git diff --check r29/plan...HEAD`.
  - Run commands in the foreground, and don't sleep-poll.
  - Run test file lists with plain commands, not zsh array expansion.
  - Don't run the full suite, the replays, or the browser or Docker suites. One exception: developer A runs the single existing replica-proxy Docker test file.
- **Commit** on your branch, ending each commit message with `Co-Authored-By: Codex <noreply@openai.com>`.
- **Don't push,** open PRs or edit issues.
- **Report** with `worker_done`.

Rules:
- Use synthetic data only.
- Never read `.env` or `agent-home/memory/*.json`.
- Make no paid calls and use no keys.
- Never commit secrets.
- Don't weaken tests.
- Don't change behaviour-digest inputs. The agent definitions and prompts under `agent-home/agents/` are digest inputs. Check whether `lib/agents/registry.js` is one too; round 23 found it isn't.

## Item plans

### 1. #304 Replica proxy render misreads `#` inside quoted strings and accepts unsafe retry values (P2, 1 point; developer A)

**Problem.** The render in `deploy/replicas-proxy-start.sh` (#286) strips comments with `index(code, "#")` (around line 34). So a `#` inside a quoted nginx string, for example `add_header X "a#b";`, hides the rest of that line from the safety checks. That includes a `non_idempotent` on the same line, which the script must refuse.

The retry check also accepts `proxy_next_upstream off http_503;` and `proxy_next_upstream_tries 0;` (0 means unlimited).

Both problems can only be reached by editing host files under `deploy/`.

**Acceptance criteria (verbatim)**
- **AC1:** the render ignores `#` inside single- or double-quoted strings when it strips comments. A unit test with `add_header X "a#b"; proxy_next_upstream error non_idempotent;` fails loudly.
- **AC2:** the start script refuses a retry file whose `proxy_next_upstream` names `off`, or whose `proxy_next_upstream_tries` is not an integer from 2 to 3. Each refusal has a unit test.

**Approach**
- **Reproduce first.** Render a base and a retry file with the issue's exact lines, and show that the script exits 0.
- **Strip comments the way nginx tokenises them.** Scan each line character by character in awk, tracking single and double quotes and backslash escapes. A `#` starts a comment only outside a quoted string. Keep the function small and commented. It must work under dash with mawk, BusyBox and GNU awk, as #286 did.
- **Check the retry values:**
  - refuse `off` anywhere in `proxy_next_upstream`;
  - require exactly one `proxy_next_upstream_tries N;` with N an integer from 2 to 3;
  - fail with the existing message format, `replicas-proxy-start: <file>: <reason>`.
- **Keep the existing refusals and the render output unchanged.**

**Tests**
- **Unit**, using `test/helpers/replicaProxyRender.js`:
  - a `#` in double quotes, a `#` in single quotes, an escaped quote, and a real comment after a quoted string;
  - a `non_idempotent` after a quoted `#` is refused;
  - `off` is refused, and tries of 0, 1, 4, `2.5` and `x` are refused, while 2 and 3 are accepted.
- **Integration:** run the real script's `render` mode under `sh` with the three awk implementations, covering the AC1 case and each AC2 refusal.
- **End-to-end:** if Docker is available, run `nginx -t` in the proxy image on a base that uses a quoted `#`, which should render and pass. A base with a hidden `non_idempotent` should stop the proxy with the message. Reuse the #286 e2e harness, and run only that file.

### 2. #305 Replica proxy render should require the retry include in every proxying location (P2, 1 point; developer A, after #304)

**Problem.** The render requires the base to include the retry file **exactly once overall**. If a second `location` also runs `proxy_pass http://vet_replicas`, there are two possible outcomes:
- it is refused, when both locations have the include;
- it silently gets nginx's default retry behaviour, with no `http_503`, when only one has it.

**Acceptance criteria (verbatim)**
- **AC1:** every `location` with `proxy_pass http://vet_replicas` includes the retry file exactly once, and the render fails loudly otherwise.
- **AC2:** tests with two locations, one with a single include and one with two.

**Approach**
- **Reproduce first:** a base with two proxying locations, where only one has the include, renders with exit 0.
- **Track `location` blocks in the awk render.** Count braces outside quoted strings and comments, reusing #304's tokeniser. For each block that contains `proxy_pass http://vet_replicas`, count its retry includes. Then:
  - require exactly one include in each proxying block;
  - reject an include in a block that doesn't proxy, or outside any block, if that's ambiguous (record the rule in `clarify.md`);
  - fail naming the file and the location, for example `location 2 has no retry include`.
- **Keep the shipped `deploy/replicas-proxy.conf` and `deploy/replicas-control.conf` rendering unchanged.** The #286 tests must still pass.

**Tests**
- **Unit:** two proxying locations, each with one include, are accepted. One location with no include is refused. One location with two includes is refused. A non-proxying location with an include follows the rule recorded in `clarify.md`. Nested braces, and braces inside quotes, are handled.
- **Integration:** the real script under the three awk implementations.
- **End-to-end:** `nginx -T` of the running Compose proxy still shows the managed retry policy in every proxying location. This is the existing #286 e2e, extended.

### 3. #306 Agent registry follows symlinked definitions outside agent-home (P2, 1 point; developer B)

**Problem.** `loadAgentRegistry` in `lib/agents/registry.js` (from about line 116) reads `agents/<id>/agent.json` with `readdirSync` and `readFileSync`. A symlinked `agent.json`, or an agent directory whose real path is outside `agent-home`, is still read. Instruction files are confined by `instructionPath()` (line 38); agent definitions are not. This predates round 23.

**Acceptance criteria (verbatim)**
- **AC1:** a definition file or agent directory whose real path is outside `agent-home` is refused with reason `outside_home`, through the #279 diagnostic.
- **AC2:** unit and integration tests with a symlinked `agent.json` and a symlinked directory.

**Approach**
- **Reproduce first:** a synthetic agent home whose `agents/clinic` is a symlink to a directory outside it, or whose `agent.json` is a symlink to a file outside it. It loads without error.
- **Confine both paths.** For each entry, take `realpathSync` of the agent directory and of its `agent.json`. Require both to sit inside `realpathSync(agentHome)`, and use the same `inside()` helper as `instructionPath`.
- **Symlinks inside `agent-home`.** A symlink that resolves to a location within `agent-home` stays allowed. Record that in `clarify.md`.
- **Close the check-then-read race.** Open the file and check the real path of the opened descriptor if the platform allows, as `openSync`/`fstatSync` already do in this module. Otherwise document the race as acceptable, because it needs host write access.
- **Refusal.** A definition outside the home is refused with the closed reason `outside_home`, through #279's `AgentRegistryError`. Add `outside_home` to the closed reason list and its tests. The diagnostic gives no path beyond the relative `agents/<id>/agent.json`.

**Tests**
- **Unit:** a symlinked `agent.json` pointing outside; a symlinked agent directory pointing outside; a symlink within the home (allowed); a dangling symlink (the existing `unreadable` reason); `outside_home` is in the closed list.
- **Integration:** `loadAgentRegistry({ agentHome })` against real temporary homes with each symlink shape.
- **End-to-end:** spawn `node server.js` with a synthetic agent home containing an outside symlink, using the #279 or #55 copied-tree seam. It exits 1 with exactly one diagnostic line naming `outside_home`, with no stack trace and no path beyond the relative one.

## Conflicts and integration order

- **Integration order:** developer A (#304, then #305), then #306.
- **Rounds 26–27 (another session):** #285 edits `scripts/rolling-deploy.js`, `deploy/replicas-routing.sh` and Compose, but not `deploy/replicas-proxy-start.sh`. #284 changes error-log registration, which #306's diagnostic may use. If #281's lint and format gate lands first, the new code must pass it. Whichever work merges second rebases.
- **Round 28** works in `lib/audit.js` and the MCP server, so there is no overlap.

## Independent validation (Claude)

Integrate `r29/integration` from `r29/plan` (`--no-ff`, in the order above), then merge the latest `origin/main`.

**Run each suite once,** except PostgreSQL, which runs twice (the second time under 8 busy loops):
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both eval replays;
- the browser suite;
- the Docker suite;
- the archive suite with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the behaviour digests compared with `main`. No change is expected.

**Mutation checks.** Revert each change locally and confirm its tests go red:
- #304: the old `index(code, "#")`, and separately, accepting `off` or unlimited tries;
- #305: the single global include count;
- #306: no real-path check.

**Edge cases to probe:**
- **#304:** an unterminated quote; a `#` at the start of a line; a `\"` escape; CRLF line endings.
- **#305:** nested `location` blocks; a location inside an `if`; `proxy_pass` to a different upstream.
- **#306:** `agent-home` itself reached through a symlink; a symlink loop; a relative symlink.

**Deliverable:** `specs/round-29-validation/converge.md`, with:
- the merge record;
- the commands and counts;
- the digests;
- the mutation results;
- the findings, each with a proposed title and ACs.

## Delivery (coordinator)

The same as round 28:
1. Write the Results section.
2. Open a PR, wait for CI, and merge with a merge commit.
3. Close #304, #305 and #306 with evidence and ticked ACs.
4. File the findings.

## Results

Codex developed the fixes. The independent Claude validator accepted all three bugs, with no blocker or important findings. The integration head is `ff18714`. The two branch merges and a merge of `origin/main` at `237ae98` (round 28, PR #370) all went in without conflicts. The full record is in `specs/round-29-validation/converge.md`.

### What was fixed

- **#304: quoted `#` and unsafe retry values.** The reproduction on `1713a47` showed that the render accepted a `non_idempotent` hidden after a quoted `#`, `off http_503`, and 0 retry tries. The render's comment stripping now follows nginx's tokenising: single and double quotes and backslash escapes, so a `#` starts a comment only outside a string. The retry file must not name `off` in `proxy_next_upstream`, and must have exactly one `proxy_next_upstream_tries` of 2 or 3.
- **#305: a retry include in every proxying location.** The reproduction showed that a second proxying location with no include rendered with exit 0, and that two locations, each with its own include, were refused. The render now tracks `location` blocks, counting braces outside strings and comments. Every block that proxies to `vet_replicas` needs exactly one retry include, and a failure names the location.
- **#306: registry symlinks outside agent-home.** The reproduction showed that a definition file and a linked `agents` parent pointing outside the home were loaded. A directly linked agent directory was refused only by accident, as `unexpected_entry`. Now the agent directory and its `agent.json` must both resolve inside `agent-home`, or the load is refused with the closed reason `outside_home` through #279's diagnostic. Symlinks inside the home are still allowed. On Linux, a `/proc` descriptor check closes the race between checking the path and reading the file.

The shipped proxy configs render byte for byte as before on mawk, BusyBox awk, gawk and BSD awk.

### Verification (validator)

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 2,273 pass, 0 fail, 130 skip |
| `npm test` with PostgreSQL 16 and TLS, on the head with `main` merged (`8aa49ab`) | 2,535 pass, 0 fail, 1 skip |
| `test:storage-guard` | 2,518 pass, 0 fail. The storage write check passed (249,140 records). |
| Clinical replay | 36 cases, capture and safety at 100% |
| Rx replay | 24 cases, citation fidelity 24 of 24 |
| Browser, Docker, archive | 71 of 71, 33 of 33, 19 of 19 |
| Audit gate, `git diff --check`, actionlint | Clean |
| Behaviour digests | Unchanged |

In the run under 8 busy loops, two load flakes appeared. Both passed on rerun: #242, and a new HA-04 one, filed as #373. All five mutations turned their tests red at unit, integration and e2e level.

### Findings filed

| Finding | Issue |
| --- | --- |
| V1: refuse variable `proxy_pass` targets and unmanaged includes in the managed base (the developer's low finding) | #371 |
| V2: resolve agent-home once, so that a symlinked home which passes the registry also serves instructions (pre-existing) | #372 |
| V3: the parent-directory race on hosts without procfs | Accepted and documented in `specs/306-*/clarify.md` |
| V4: flaky test, the HA-04 replica-kill chat e2e gets 502 instead of 409 under CPU load | #373 |
| V5: #242 failed in 1 of 4 full PostgreSQL runs | Evidence added to #242 |
