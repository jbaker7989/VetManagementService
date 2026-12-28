# VetScribe development plan for round 23

**Base:** `origin/main` at `d668d31` (round 22 merged, PR #303)
**Scope:** three bug stories, in priority order
**Estimate:** 4 points
**Developers:** Claude, one per bug, in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which does all the GitHub work.

## How the bugs were chosen

These are the next open bugs by priority. There are no free P0 or P1 bugs: the rest belong to the other session's rounds 17 and 18, or need paid live evaluations (#68, #39). Among the P2 bugs, in issue order, these are skipped:

- **#93:** round 20, which is waiting for Codex;
- **#241, #242 and #243:** rounds 17 and 18 (the other session);
- **#248:** round 18;
- **#274 and #278:** they change the behaviour digests, so they wait for a round that ships new paid live reports.

That leaves **#277, #279 and #286**, in that order.

#292 is partly done: round 22's V1 delivered its AC1 and AC2, leaving only a documentation criterion. It's queued for round 24 with #293 and #294.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#277](https://github.com/jbaker7989/VetManagementService/issues/277) Concurrent rolling-deploy drain commands can drain every replica | P2 | 1 | `scripts/rolling-deploy.js`; its tests |
| 2 | [#279](https://github.com/jbaker7989/VetManagementService/issues/279) A malformed agent registry file prints an uncaught stack trace at startup | P2 | 1 | `lib/agents/registry.js` error path and the `server.js` start-up diagnostics |
| 3 | [#286](https://github.com/jbaker7989/VetManagementService/issues/286) Replica proxy retry settings depend on exact-whitespace awk rewriting | P2 | 2 | `deploy/replicas-proxy-start.sh`, `deploy/replicas-proxy.conf` and the Docker or proxy tests |

## Workflow and handoff

The workflow is the same as rounds 21 and 22:

- **Prove the bug first** on `r23/plan`. Fix the defect that's actually proven, and say so if it differs from the issue.
- **Spec Kit:** `spec.md` (the ACs verbatim with IDs), a short `clarify.md`, `plan.md`, `tasks.md` and `converge.md`.
- **Test first:** commit the red tests alone, with `evidence/red.log`, then `evidence/green.log`.
- **Targeted gates only:**
  - your new and changed test files, plus the existing tests of the modules you touch;
  - one throwaway PostgreSQL 16 or Docker stack, only where your own test needs it;
  - the audit gate;
  - `git diff --check r23/plan...HEAD`.

  Run commands in the foreground, and don't sleep-poll.
- **Commit** on `r23/<issue>-<slug>`, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push or open PRs, and don't edit issues.
- **Report** with `worker_done`.

**Rules for workers:**
- Use synthetic data only.
- Never read `.env` or `agent-home/memory/*.json`.
- Make no paid calls and use no API keys.
- Never commit secrets.
- Don't weaken tests.
- **Don't change behaviour-digest inputs.** Check `clinicalBehaviorFiles` and the Rx digest file list, and report any change you think is needed. Agent definitions and prompts are digest inputs.
- Any new PostgreSQL fixture pool uses the tolerant error-listener pattern (see round 22's plan).

## Item plans

### 1. #277 Concurrent rolling-deploy drain commands can drain every replica (P2, 1 point)

**Reported.** `drain` checks for a ready peer before draining. Two drains run at the same moment could both pass the check and empty the pool.

**The current code. Check this first.** `main()` in `scripts/rolling-deploy.js` (about line 129) runs `mkdir /var/lib/vet-routing/roll.lock` in the proxy container before **every** action (`roll`, `rollback`, `add` and `drain`), and removes the lock in `finally`. `mkdir` is atomic, so a second command should fail to take the lock. Find out:
- whether that's really true when two commands run together, for example both through `docker compose exec`;
- what the losing command prints. AC1 asks for a clear message;
- what happens to a **stale lock** after a crash or SIGKILL between `mkdir` and `rmdir`. Is the operator told how to recover, and is that in the runbook?

**Acceptance criteria (verbatim)**
- **AC1.** Concurrent `drain`, `roll`, `add` or `rollback` commands against one project are refused with a clear message, by a lock taken in the proxy or the database.
- **AC2.** A test runs two drains at once, and exactly one goes ahead.

**Approach**
- **If the lock already serialises the commands:** deliver AC2 as regression tests. If the losing command's message isn't clear (for example a raw `mkdir: can't create directory`), make it clear: "Another rollout command holds the lock (since <time>); wait, or follow the runbook's stale-lock steps." Record the holder and its start time in the lock directory, with no secrets.
- **If the commands aren't serialised:** fix it with the atomic lock.
- **Stale lock.** Document the recovery in `docs/devops/production-runbook.md`, next to #181's rolling-deploy section. Optionally add a `--break-lock` command that refuses while a holder process is alive.

**Tests**
- **Unit:** with a fake proxy runner, the lock is acquired before any action, released on success and on failure, and the losing command gets the clear message.
- **Integration:** two real `main()` invocations against a fake proxy that runs real `mkdir` and `rmdir` in a temp directory, at the same time. Exactly one goes ahead, and the other is refused with the message.
- **End-to-end:** in the Docker replica stack (reuse the #181 harness, and keep it minimal), run two `drain` commands at once. Exactly one drains, and the pool keeps a ready replica.

### 2. #279 A malformed agent registry file prints an uncaught stack trace at startup (P2, 1 point)

**Problem.** `loadAgentRegistry()` in `lib/agents/registry.js` (from about line 57) runs when the module loads: `lib/tools.js`, `lib/rxAgent.js`, `lib/metrics.js` and `lib/store.js` all import `agentRegistry`. A malformed `agent-home/agents/<id>/agent.json` throws `Agent registry <id>/agent.json: <message>`, with the original error as its `cause`, before `server.js` has installed its startup handlers. Node then prints an uncaught stack trace.

There is also a privacy gap: the `JSON.parse` and zod messages can **quote the file's contents**, and AC1 forbids that.

**Acceptance criteria (verbatim)**
- **AC1.** A malformed registry file stops startup with one reviewed diagnostic: the file, the reason and the exit code, with no stack trace and no file contents.
- **AC2.** A test starts `server.js` with a malformed synthetic registry and checks the exit code and stderr.

**Approach**
- **Find out first whether `lib/agents/registry.js` is a behaviour-digest input.** If it is, put the fix where no digest input changes. For example, `server.js`, or the entry point that imports it, could load the registry in a guarded step and print the reviewed diagnostic. If it isn't, fix it in the registry's error path. Record which one you chose.
- **The diagnostic.** Give it a closed reason vocabulary: `invalid_json`, `schema`, `id_mismatch`, `unknown_tool`, `write_tool_without_propose`, `tool_context`, `instruction_path`, `unexpected_entry`, `no_definitions` and `duplicate_context`. Print one line, `Agent registry: <dir>/agent.json is invalid (<reason>); fix the file and restart`, then exit with a documented non-zero code. Use the existing startup exit convention in `lib/startupChecks.js` or `lib/startupGuard.js`.
- **Leave out:** stack traces, `cause` text and file contents. Keep a zod issue's **path** (for example `allowedTools[2]`) only if it carries no values.
- **Check the other entry points** that import the registry: `agent-home/mcp/server.js`, `scripts/eval.js` and the CLIs. Each should either use the same guard or have its behaviour documented. The MCP server matters most.

**Tests**
- **Unit:** each reason maps to its closed code, and the message carries no fixture value (a canary string in the bad JSON).
- **Integration:** `loadAgentRegistry({ agentHome })` against a temporary synthetic agent home with one malformed file per reason returns the reviewed error.
- **End-to-end:** spawn `node server.js` with a synthetic agent home that has a malformed `agent.json`, using the existing fixture seam. If `server.js` has no agent-home override, add a test-only one that is refused in production mode, and say so. Check the exit code and that stderr is exactly one diagnostic line, with no `at ` stack frames and no canary. Do the same for the MCP server if its behaviour changes.

### 3. #286 Replica proxy retry settings depend on exact-whitespace awk rewriting (P2, 2 points)

**Problem.** Lines 14–15 of `deploy/replicas-proxy-start.sh` rewrite `deploy/replicas-proxy.conf` with `awk`. They match two exact lines, eight-space indentation included, to add `http_503` to `proxy_next_upstream` and raise `proxy_next_upstream_tries` to 3. If the base file is reformatted, the substitution silently does nothing. nginx still starts, but a draining replica's 503 then reaches staff instead of being retried.

**Acceptance criteria (verbatim)**
- **AC1.** The managed settings are supplied as their own include or template rather than by editing another file's text. Otherwise the start script fails, with a clear message, when it hasn't applied each expected substitution exactly once.
- **AC2.** A test renders the managed config and asserts the effective `proxy_next_upstream` and `proxy_next_upstream_tries` values, plus the absence of `non_idempotent`.
- **AC3.** A second test reformats the base config's whitespace and shows that the result is still correct, or that the script fails loudly.

**Approach**
- **Prefer the include.** Move the retry directives out of `replicas-proxy.conf` into a managed include, for example `deploy/replicas-retry.conf` or a template rendered by the start script.
  - The HA-04 file then includes it, and the managed stack overrides it with its own include, with no text editing.
  - Keep #180's rule: **no `non_idempotent`**, so POSTs are never retried on another replica.
  - Keep the upstream-pool include rewrite only if it can also be made robust. Otherwise make it fail loudly when its anchor isn't found exactly once.
- **If the include isn't feasible:** count each substitution, and exit non-zero with a clear message unless each one applied exactly once.
- **Keep the local and replica configs aligned.** `deploy/local-proxy.conf` and `replicas-proxy.conf` share a header policy, so check their sync comment.

**Tests**
- **Unit:** render the managed config with the start script's logic, run in a temp directory or as `sh` with the paths overridden. Assert `proxy_next_upstream error timeout http_503;`, `proxy_next_upstream_tries 3;`, no `non_idempotent`, and the active-pool include.
- **Integration:** reformat the base config (tabs, two spaces, extra blank lines), and the rendered result is still correct, or the script fails with the message.
- **End-to-end:** if Docker is available, `nginx -t` on the rendered config in the proxy image, plus the existing #181 Docker test (one file) showing a draining replica's 503 retried on its peer. Run only that Docker file.

## Conflicts and integration order

- **#277 and #286 both touch the replica deploy.** #277 changes `scripts/rolling-deploy.js` and #286 changes `deploy/replicas-proxy-*`. Each keeps to its own files, and both may add a runbook section. Merge #286 first, then #277.
- **#279** touches the registry and start-up area, separate from the other two.
- **Integration order:** #286, #277, #279.
- **Round 20 (Codex)** works on migrations and `scripts/rolling-deploy.js` preflight (#182), which **overlaps #277**. Whichever round merges second rebases and keeps both changes.

## Independent validation (Claude)

The validator integrates `r23/integration` from `r23/plan` (`--no-ff`, in the order above).

**Run each suite once,** except PostgreSQL, which runs twice (the second time under load). Record each command, its SHA and its counts.
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both replays, the browser suite, the Docker suite, and the archive suite with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the digests compared with `main` (`d668d31`). No change is expected.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #277: no lock;
- #279: a raw throw;
- #286: the old exact-whitespace awk with a reformatted base.

**Edge cases to probe:**
- **#277:** a stale lock; `rollback` while a `drain` is running; a lock left after SIGKILL.
- **#279:** an empty file; a 10 MB file; a symlinked `agent.json`; a permission-denied file; an unknown top-level key.
- **#286:** CRLF line endings; a directive inside a comment; two `location` blocks.

**Deliverable:** `specs/round-23-validation/converge.md`, with:
- the merge record;
- the commands and their counts;
- the digests;
- the mutation results;
- the findings, with proposed issue titles and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR, wait for CI, and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #277, #279 and #286 with evidence and ticked ACs.
4. File the findings.

## Results

_To be written after validation._
