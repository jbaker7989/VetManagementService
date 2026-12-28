# VetScribe development plan for round 19

**Base:** `origin/main` at `8988a41` (PR #273 merged)
**Scope:** three stories and one bug story, in priority order
**Estimate:** 15 points (12 for the stories, 3 for the bug)
**Developers:** Codex, one per item, working in parallel. **Validator:** Claude. **Coordinator:** this session, which handles all GitHub work.

## How the items were chosen

Open stories are ranked by the priority of their feature, then their own priority, then dependencies. All three stories belong to P0 features (DB-001 #133, HA-001 #170, SEC-003 #172), and all are P1.

The following are excluded, and why:

- **Another session's rounds 17 and 18.** These are #56, #57, #58, #59, #60, #61, #241, #242, #243 and #248, plus the bugs round 17 found (#254–#259, #261) and the browser virtual-time work (#262–#265, #270–#272).
- **P0 stories that are blocked:**
  - #164 needs the medical director;
  - #43 needs staging configuration from the owner;
  - #163 and #167 depend on round 17 and 18 agents and on paid live evaluations.
- **Work that needs a staging environment or an outside party:**
  - #145 DB-12 needs a point-in-time recovery restore drill in staging;
  - #183 HA-07 has a staging failover drill and depends on #145;
  - #195 SEC-03f needs an external test.
- **Items that need a paid live evaluation:** #68 and #39.

| Order | Issue | Type | Priority | Points | Working area |
| ---: | --- | --- | --- | ---: | --- |
| 1 | [#144](https://github.com/jbaker7989/VetManagementService/issues/144) DB-11: Storage completeness guard | Story | P1 (feature P0) | 2 | Test tooling: a file-system write recorder, plus an inventory of in-memory stores |
| 2 | [#181](https://github.com/jbaker7989/VetManagementService/issues/181) HA-05: Multi-replica deployment with zero-downtime rolling deploys | Story | P1 (feature P0) | 5 | `docker-compose.*.yml`, `deploy/`, drain on shutdown, the runbook and the Docker tests |
| 3 | [#192](https://github.com/jbaker7989/VetManagementService/issues/192) SEC-03c: Credential and key lifecycle | Story | P1 (feature P0) | 5 | Machine-token expiry, signing-key rotation, expiry alerts, the rotation runbook |
| 4 | [#252](https://github.com/jbaker7989/VetManagementService/issues/252) Hidden tool and workflow errors can print clinical values to service logs | Bug | P1 | 3 | `lib/publicError.js` and its callers (chat, intake, approvals, MCP) |

#252 had no estimate; this plan sizes it at 3 points. #181's own dependencies (HA-03 #179, HA-04 #180, DB-03 #136) are all on `main`.

## Workflow and handoff

The process is the same as rounds 14 to 16, but **Codex develops** and **Claude validates**.

1. **Set up.** Each Codex developer works in its own new worktree from `r19/plan`, on the branch `r19/<issue>-<slug>`. Before writing code, read:
   - `AGENTS.md`;
   - `.specify/memory/constitution.md`;
   - the live issue (`gh issue view <n>`, read-only);
   - this plan.
2. **Specify first (spec-driven development, SDD).** With Spec Kit, write `specs/<issue>-<slug>/` containing:
   - `spec.md`, with the acceptance criteria verbatim and given IDs (AC1, AC2 and so on);
   - `clarify.md`, recording each ambiguity and the decision taken;
   - `plan.md`, `tasks.md` and `analysis.md` (a consistency check of spec against plan against tasks);
   - `converge.md`, the final mapping from each AC to its tests and evidence.
3. **Test first (test-driven development, TDD).** The test stories come first:
   - Write the failing tests for every AC and commit them alone as `test: red tests for #<n>`.
   - Record that failing run in `specs/<n>-*/evidence/red.log`.
   - Then implement until the tests pass, and record that run in `evidence/green.log`.
   - Each AC needs at least one **unit** test, one **integration** test (real SQLite or PostgreSQL, real file system or real child processes) and one **end-to-end** test (through the running app's normal HTTP, CLI or Docker entry point).
4. **Check before handing back.** Run all of these and record each command with its pass, fail and skip counts in `evidence/gates.log`:
   - `npm test`;
   - `npm test` with a throwaway PostgreSQL 16, using a password from `openssl rand -hex 16`, never committed, with the container removed afterwards;
   - both eval replays;
   - `node scripts/audit-gate.js`;
   - `git diff --check`.

   Also run the area's own suite: `npm run test:docker` for #181, and `npm run test:archive` for #192.
5. **Hand back.**
   - Commit on your branch, ending each message with the co-author line Orca gives you.
   - Don't push, open PRs or edit GitHub issues.
   - Report with `worker_done`: the branch, the head SHA, a table mapping each AC to its tests, the red and green evidence, the gate counts, and any finding you didn't fix.

### Rules for every worker

- Use synthetic data only.
- Never read or print `.env` or `agent-home/memory/*.json`.
- Make no paid model calls and use no API keys (`VET_EVAL_API_KEY=''` for replays).
- Don't change GitHub settings, labels, secrets or issues.
- Never commit a password, private key or token. Generate keys in tests in temporary directories at test time.
- Stay inside your item's area. If another item's file must change, keep the change minimal and say so in the report.
- Don't weaken or delete an existing test to make a change pass. If an existing test is wrong, say why in the report.

## Item plans

### 1. #144 DB-11: Storage completeness guard (2 points)

**Goal.** A guard in CI that proves the app writes no clinical or operational state outside the database, and that no in-memory store listed in DB-001's Scope survives as the only copy.

**Acceptance criteria (verbatim from the issue)**
- **AC1.** A CI test runs the full suite and a scripted e2e session with file-system writes recorded. It fails if anything is written outside an allowlist: the OS temp directory for tests, eval artefacts, and the catalog build outputs from the refresh job.
- **AC2.** A test asserts that the in-memory stores listed in Scope are gone or backed by the database.

**Approach**
- **A write recorder.** Add `test/helpers/fsWriteRecorder.js`, a preload module for `node --import`.
  - It wraps the writing functions of `node:fs` and `node:fs/promises`: write, append, open with write flags, mkdir, rename, copy, unlink, rm and symlink, plus their callback and stream forms.
  - It records each absolute target path to an NDJSON file named by `VET_FS_RECORD`.
  - It must never change behaviour; recording only.
- **A checker.** Add `scripts/check-storage-writes.js`. It reads the record and fails, listing each offending path, unless the path falls under an allowlist:
  - `os.tmpdir()`, including the realpath on macOS;
  - the eval report and artefact folders;
  - the catalog refresh build outputs;
  - `node_modules/.cache`.

  The allowlist lives in one exported constant, and each entry has a comment saying why it's allowed.
- **The scripted e2e session.** Start the real server with `VET_DATA_DIR` set to a temporary directory and SQLite storage, and run it under the recorder. Then, over HTTP:
  - sign in with the test OIDC provider;
  - create a patient and a visit;
  - run a chat turn with the replay session;
  - approve a change;
  - run an intake;
  - take a snapshot.

  The test checks two things:
  - **(a)** No write outside the allowlist.
  - **(b)** With PostgreSQL configured (the run is skipped when `VET_PG_TEST_URL` is unset), no clinical writes under `VET_DATA_DIR` either, because PostgreSQL mode must keep everything in the database.
- **The full-suite run.** Add an npm script, `test:storage-guard`, that runs `npm test` under the recorder and then the checker. Add it as a step in the CI `test` job.
  - Tests that write to the repository on purpose (for example fixture regeneration) must use the OS temp directory or be listed with a reason.
  - Any real offender the guard finds is a finding: fix it if it's small and in test tooling; otherwise report it.
- **The in-memory inventory (AC2).** Add `test/storage-completeness.test.js`.
  - It lists each in-memory structure named in Scope: OIDC states, staff sessions, chat sessions, pending intakes and uploads, pending approvals, proposal outcomes, rate windows, the roster, catalog flags, leases and the archive lock.
  - For each one it asserts either that it's backed by the authority (written through `durableState` or the port, and surviving a store reopen), or that it's an explicitly allowed cache that's rebuilt from the database on start.
  - It searches `lib/` and `server.js` for top-level `new Map()` and `new Set()` in modules that hold state, and fails on any one that isn't on a reviewed allowlist with a reason, so a new in-memory store can't be added silently.

**Tests**
- **Unit:** the recorder records each write API, and the checker accepts the allowlist and rejects a write to the repository root, to `agent-home/memory`, and to `VET_DATA_DIR` in PostgreSQL mode.
- **Integration:** a real child process writes to the temp directory and to a repository path, and the checker fails only on the second one.
- **End-to-end:** the scripted HTTP session above.

**Risks**
- Runtime cost: keep the recorder cheap, with a buffered append and one line per write.
- Symlinked temp directories on macOS: resolve paths with `realpath`.
- Do not break `npm test` concurrency.

### 2. #181 HA-05: Multi-replica deployment with zero-downtime rolling deploys (5 points)

**Goal.** A deployment definition with at least two app replicas behind a TLS-terminating load balancer that routes on `/readyz`, where a one-at-a-time rolling deploy loses no request.

**Acceptance criteria (verbatim)**
- **AC1.** A deployment definition (Compose or Kubernetes) runs at least two app replicas behind a TLS-terminating load balancer that routes on `/readyz`.
- **AC2.** A rolling deploy drains one replica at a time; a smoke test running throughout sees no failed request.
- **AC3.** The runbook documents scaling, draining and rollback.

**Existing pieces.** These are already on `main`:
- `docker-compose.deploy.yml`, `docker-compose.proxy.yml`, `deploy/replicas-proxy.conf` (#180) and `deploy/local-proxy.conf` (#191);
- `/readyz` and graceful shutdown (`lib/shutdown.js`);
- the HA-03 scheduled-work leases and the HA-04 durable sessions and turn leases.

Read them first, and extend them rather than duplicate them.

**Approach**
- **The deployment definition.** Add `docker-compose.replicas.yml` (or extend the proxy compose file). It runs:
  - PostgreSQL 16;
  - a one-shot migrator service;
  - `app1` and `app2` (and an `app3` profile) from the same image, with `VET_STORAGE=postgres`;
  - nginx with TLS. Generate a throwaway self-signed certificate at test time, and never commit a key.
- **Routing on readiness.** Open-source nginx has no active health checks. Use one of these, and record the decision in `clarify.md`:
  - **(a)** Passive health checks plus a drain contract: during shutdown the app first turns `/readyz` to 503, then refuses new requests with `Connection: close` and 503 for a drain window while in-flight requests finish, so nginx's `proxy_next_upstream error timeout http_503` moves idempotent requests on.
  - **(b)** A small readiness sidecar that rewrites the upstream list.

  Prefer (a). Make sure that **non-idempotent POSTs are never retried on another replica** (the #180 rule). A POST that arrives at a draining replica before it reaches the app must get a clean 503 that the client can retry, not a half-applied write.
- **Drain sequence in the app.** On SIGTERM, `lib/shutdown.js` must do these in order:
  1. mark the app not ready, so `/readyz` returns 503;
  2. keep serving in-flight requests and streams for up to `VET_DRAIN_MS` (default 10 s, and below the compose `stop_grace_period`);
  3. stop accepting new connections and release its leases;
  4. exit.

  Check what's already there and add only what's missing.
- **The rolling deploy script.** Add `scripts/rolling-deploy.sh` (POSIX), or a Node equivalent. For each replica in turn:
  1. drain it;
  2. stop it;
  3. start it on the new image tag;
  4. wait until its `/readyz` returns 200 through the proxy;
  5. move to the next.
- **The smoke test.** Add `scripts/deploy-smoke.js`. Through the proxy, over TLS with the test CA, it runs a steady loop of reads (`/readyz`, signed-in `GET /api/patients`) plus idempotent writes with an idempotency key. It reports any failed or 5xx request with its time.
- **Docker end-to-end test.** Add `test/docker/ha05-rolling-deploy.docker.test.js`. It starts the stack, starts the smoke loop, runs the rolling deploy across both replicas, and asserts zero failed requests and that both replicas served traffic before and after. It must also prove a replica's stop really happened, not that the test only ran against one.
- **The runbook.** Update `docs/devops/production-runbook.md`, or add a section, covering:
  - scaling up and down;
  - draining a replica by hand;
  - the rolling deploy;
  - rollback to the previous tag;
  - what staff see during a deploy;
  - how sticky sessions behave.

**Tests**
- **Unit:** the shutdown drain state machine with a fake clock: readiness flips first, in-flight requests finish, new requests get 503 during the drain, and leases are released.
- **Integration:** two real app processes on one PostgreSQL behind a Node test proxy, or real nginx if Docker is available. Sending SIGTERM to one mid-load loses no idempotent request.
- **End-to-end:** the Docker test above.

**Risks**
- Docker tests are slow, so keep the stack minimal.
- Linux CI runners have the host-route issue #260 fixed. Reuse its approach.
- Don't change the HA-04 affinity configuration in a way that breaks the `#180` and `#260` tests.

### 3. #192 SEC-03c: Credential and key lifecycle (5 points)

**Goal.** Every credential and key has a documented, tested rotation procedure. Machine tokens and certificates expire, and an alert fires before they do.

**Acceptance criteria (verbatim)**
- **AC1.** Rotation is documented and tested for machine API tokens, the staff OIDC client secret, PostgreSQL owner/app/archive-reader roles, archive signing keys and the model provider key.
- **AC2.** Rotating the archive signing key keeps every earlier batch verifiable (key IDs in manifests).
- **AC3.** Machine tokens carry an expiry; tokens and certificates near expiry raise an alert (OBS-03).

**Investigate first and record in `clarify.md`:**
- how machine API tokens are issued and checked today (`VET_MCP_API_TOKEN`, integration tokens, `lib/requestGuard.js`, `agent-home/mcp/`);
- how archive signing works (`lib/archive/signing.js` already puts a `keyId` in signatures) and how `lib/archive/verify.js` picks a public key;
- how the OBS-03 alert rules are defined (`deploy/prometheus/`, `docs/devops/slo-alerts.md`, `lib/metrics.js`).

**Approach**
- **Machine-token expiry (AC3).**
  - Machine tokens gain an expiry: an `exp` field in the token record or configuration. A token without an expiry is refused in production mode (with a clear startup error); local development keeps working.
  - Checking supports **two active tokens at once**, the current one and the next, so a rotation has no downtime.
  - An expired token is refused with the existing 401 and an audited reason. It never echoes the token.
- **Signing-key rotation (AC2).**
  - Verification takes a **keyring** that maps each `keyId` to a public key, for example `VET_ARCHIVE_VERIFY_KEYS` as a JSON or PEM bundle.
  - New batches are signed with the current key. Verifying any earlier batch picks its public key by the `keyId` in that batch's manifest.
  - A missing or unknown `keyId` fails verification closed, with a specific code.
  - A rotation script, or the documented commands, generates a new key pair, adds it to the keyring and switches signing without making any earlier batch unverifiable.
- **Expiry alert (AC3).**
  - Add a metric, `vet_credential_expiry_seconds{kind,id}` (seconds until expiry, with label values from a closed set and never the secret), for machine tokens and TLS or OIDC certificates where the app can see them.
  - Add a Prometheus alert rule that fires when any value falls below 14 days, with a runbook link, following the OBS-03 rule conventions and their existing tests.
- **Rotation runbook (AC1).** Add `docs/security/credential-rotation.md`, with one section each for:
  - machine API tokens (the two-token overlap);
  - the staff OIDC client secret (`VET_OIDC_CLIENT_SECRET` handling, overlap where the identity provider allows it, restart order);
  - the PostgreSQL owner, app and archive-reader roles (`ALTER ROLE … PASSWORD` order with a rolling restart, using the #181 drain if it's available, otherwise one restart);
  - the archive signing keys (keyring);
  - the model provider key.

  Each section gives the steps, the order, the rollback and how to verify the rotation worked.
- **Rotation tests (AC1).** For each credential, as far as it can be tested without outside services:
  - **Machine token:** old and new tokens both work during the overlap; after removal, the old one gets 401.
  - **PostgreSQL app role:** change the password on a throwaway database, roll the pool, and confirm the app keeps serving or reports 503 and recovers. Skip without `VET_PG_TEST_URL`.
  - **OIDC client secret:** swap it on the test OIDC provider and restart, and sign-in still works.
  - **Archive keyring:** sign batch 1 with key A, rotate to key B, sign batch 2, and verify both. Removing A from the keyring fails batch 1 with the specific code.
  - **Model provider key:** the configuration reload or restart picks up the new key. Use a stub provider only, never a real key.

**Tests**
- **Unit:** token expiry and overlap checks; keyring lookup and the unknown-`keyId` refusal; the expiry metric's values and closed labels.
- **Integration:** a real archive cycle across a key rotation (`npm run test:archive` with PostgreSQL); a real PostgreSQL role password rotation.
- **End-to-end:**
  - an HTTP request with an expired machine token gets 401 and a sign-in with the new token works;
  - the `/metrics` scrape shows the expiry gauge;
  - the alert rule unit test fires at 13 days and not at 15.

**Risks**
- **Never log a token, key or password.** Add a test that captures stderr during the rotation tests and asserts no secret material appears.
- **Keep the change backward compatible:** an existing single `keyId` deployment must verify unchanged.
- **Area overlap:** the archive code is shared with #250 and #267, which are not in this round.

### 4. #252 Hidden tool and workflow errors can print clinical values to service logs (bug, 3 points)

**Goal.** For hidden errors, the service log keeps only approved metadata (reason category, operation, correlation ID) and never the exception's text, which can carry clinical values, internal URLs or connection strings.

**Acceptance criteria (verbatim)**
- **AC1.** For hidden errors, service diagnostics use approved metadata only, retaining the reason category, relevant operation and safe correlation information. Clinical values, internal URLs and connection details embedded in exception text stay out of stdout and stderr.
- **AC2.** Preserve the existing client-safe responses and authorized durable error records. Review each chat, intake, approval and MCP use of the shared formatter.
- **AC3.** Verify the formatter with unit coverage, inject a representative error through a real tool or storage boundary for integration coverage, and capture output from a running service for end-to-end coverage.

**Approach**
- **Reproduce first, as written in the issue.** On the HTTP chat route, a synthetic session adapter returns an `EIO` whose message contains a synthetic patient name. Capture stderr. The red test must show the name in the `agent turn failed: hidden from client (io_error)` line.
- **Change `publicMessage(err, fallback, { log, context })` in `lib/publicError.js`.** For hidden (non-public) errors, the log line holds only:
  - the context or operation;
  - `reasonCode(err)`, from the existing closed vocabulary;
  - `err.code` when it matches a safe pattern (for example `EIO`, `ECONNRESET`, `23505`);
  - the error class name;
  - a correlation ID: the request ID, turn ID or run ID where the caller has one.

  It must **not** include `err.message`, `err.stack`, `err.detail`, `err.cause` or any other field taken from the error.
  - Add an opt-in debug mode only if one already exists for #189 and #87. Otherwise don't add one; leave it as a recorded decision in `clarify.md`.
- **Check every caller of the formatter** in `lib/tools.js`, `lib/intake.js`, `lib/patientStatus.js`, `lib/approvalGate.js`, `server.js` and `agent-home/mcp/server.js`, and any other place that logs `err.message` for a hidden error (`grep -rn "err.message\|error.message\|\.stack" lib server.js agent-home/mcp`).
  - Each one either uses the formatter or has a written reason.
  - Client responses and durable error records stay byte-for-byte as they were. Lock them in with snapshot assertions before the change.

**Tests**
- **Unit:** a table of hidden errors whose messages, causes and details carry a patient name, a `postgres://user:pw@host` URL, an internal `http://10.x` URL and a stack. None of them reach the log line; the approved fields do. Public errors behave as before.
- **Integration:** a real storage failure (a write to a closed or read-only SQLite authority, or a failing PostgreSQL pool) whose message carries synthetic clinical text, and a real tool failure through `lib/tools.js`. Captured stderr contains neither.
- **End-to-end:** start the real server as a child process. Drive chat, intake, an approval write and an MCP proposal failure over their normal entry points, each with a synthetic name in the injected error. The child's stdout and stderr contain no injected value, and client responses are unchanged.

**Risks**
- On-call staff lose detail in logs. Keep the reason code and correlation ID so incidents can still be traced, and say so in `docs/devops/on-call-runbook.md`.

## Conflicts and integration order

- **Areas are separate:** #144 is test tooling and CI, #181 is deployment and shutdown, #192 is tokens, the archive keyring and metrics, and #252 is error logging.
- **Expected overlaps:**
  - `lib/shutdown.js` (#181) and `lib/metrics.js` (#192, and possibly #181) are each owned by one item.
  - `.github/workflows/ci.yml` (#144 adds a step; #181 may add a Docker step).
  - `package.json` scripts.
- **Integration order:** #252, then #144, #192 and #181.
  - #252 goes first because it's small and the #144 guard should see its final logging.
  - #144 goes before #181 and #192 so that the guard runs across their new tests during validation.
- **Rounds 17 and 18 (the other session)** work on agents and orchestration, which doesn't overlap. Whichever round merges second rebases on the other.

## Independent validation (Claude)

The validator integrates `r19/integration` from `r19/plan` with `git merge --no-ff` of each branch, in the order above.

**Run, recording each command, the SHA and the counts:**
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with a throwaway PostgreSQL 16, **twice**, the second time under CPU load;
- both eval replays;
- `QA_CHROME=... npm run test:browser`;
- `npm run test:docker`;
- `npm run test:archive` with PostgreSQL;
- the new `test:storage-guard`;
- `node scripts/audit-gate.js`, `git diff --check` and `actionlint`;
- the clinical and Rx behaviour digests compared with `main`.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #252: put `err.message` back into the log line;
- #192: drop the expiry check, and drop the keyring lookup;
- #181: drop the readiness flip before drain;
- #144: plant a write under the repository root and under `VET_DATA_DIR` in PostgreSQL mode.

**Edge cases to probe:**
- **#252:** errors with a `cause` chain, an `AggregateError`, non-Error throws (strings, objects with `message`), and `pg` errors with `detail`, `where` and `hint`.
- **#192:**
  - token expiry exactly at `now`;
  - clock skew;
  - two tokens with the same ID;
  - an empty keyring;
  - a `keyId` with path characters;
  - a manifest without a `keyId` (the old single key).
- **#181:**
  - SIGTERM during a streaming chat turn;
  - both replicas draining at once;
  - a replica that never becomes ready, where the deploy must stop and not take down the second;
  - a POST during a drain.
- **#144:** writes through streams and `fs.cp`, child processes that don't inherit the preload, and symlinked temp directories.

**Severity:**
- **Blocker:** wrong clinical data, data loss, or a security hole.
- **Important:** a reachable defect that breaks an AC or a documented guarantee.
- **Nit:** style, docs, or a defect reachable only by changing host files.

Fix blockers and important findings on the integration branch, test-first. Report nits, and anything outside the round, as findings for the coordinator to file.

**Deliverable:** `specs/round-19-validation/converge.md`, containing:
- the merge record;
- the commands and counts;
- the digests;
- the mutation results;
- a findings table: ID, severity, story, evidence and proposed fix.

## Delivery (coordinator)

1. Write the Results section of this plan.
2. Open a PR from `r19/integration` to `main`. Wait for CI (`test`, `eval`, `docker`, `audit`) and merge with a merge commit; never merge on red.
3. Close #144, #181, #192 and #252 with evidence comments and ticked ACs.
4. File each finding as a new issue with priority, points and acceptance criteria.

## Results

All four items were accepted by the independent Claude validator. The integration head is `4063c8f` (code head `fe1ade0`); the full record is `specs/round-19-validation/converge.md`.

### What shipped

- **#252: logs keep only approved metadata for hidden errors.** For hidden errors, chat, intake, approval, tool, MCP and storage failures now log the operation, reason code, safe error code, class and correlation ID, never the exception text. Client responses and durable error records are unchanged.
- **#144: the storage completeness guard.** `npm run test:storage-guard` runs the whole suite under a file-system write recorder, and CI fails on any write outside a reviewed allowlist. An inventory test stops any new in-memory store from being added silently. The guard found two real writes:
  - **F1:** every chat, intake and specialist session locked `agent-home/settings.json.lock`. Fixed in this round with an in-memory settings manager (`lib/agentSettings.js`).
  - **F2:** PostgreSQL mode still writes `backups/changes.jsonl`. This is allowed by three exact exceptions tagged #206, to be removed with DEP-01.
- **#192: the credential and key lifecycle.**
  - Machine tokens expire, and two can be active at once for zero-downtime rotation.
  - Archive verification uses a keyring looked up by `keyId`, so earlier batches stay verifiable after a rotation.
  - A credential-expiry metric and alert fire 14 days ahead.
  - `docs/security/credential-rotation.md` covers machine tokens, the OIDC secret, PostgreSQL roles, signing keys and the model provider key.
- **#181: rolling deploys with no downtime.**
  - `docker-compose` runs two or more replicas behind TLS nginx, with drain on shutdown: readiness turns off first, then in-flight requests finish.
  - `scripts/rolling-deploy.js` does drain, roll, add and rollback.
  - In the final rehearsal, a smoke test sent 306 TLS requests during a rolling deploy, with no failures.
  - The runbook covers scaling, draining and rollback.

### Verification (validator, at `fe1ade0`)

| Check | Result |
| --- | --- |
| `npm ci` | OK, 0 vulnerabilities |
| `npm test` without PostgreSQL | 1,825 pass, 0 fail, 52 skip |
| `npm test` with PostgreSQL 16 | 1,978 of 1,978, twice; the second run was under 8 busy loops |
| `test:storage-guard` | PostgreSQL: 1,978 pass, 37,903 writes checked. SQLite: 1,825 pass, 35,271 writes checked |
| Clinical and Rx replays | 36 of 36; 24 of 24 |
| Browser, Docker, archive with PostgreSQL | 64 of 64; 30 of 30; 19 of 19 |
| Audit gate, `git diff --check`, actionlint | Clean |

Every mutation turned its tests red. None of the timing failures the developers saw under load reproduced in five full runs.

### Process change

The developers first ran full suites in parallel, which pushed the machine's load average to about 60 on 10 cores and made the runs slow and flaky. Partway through the round, developers switched to targeted tests only, and the validator ran every full suite once on the integration branch. Later rounds work this way.

### Owner action (release condition)

#252 changes both behaviour digests:
- **Clinical:** `d6df48aa…` becomes `de58dd64…`.
- **Rx:** `6554f3bb…` becomes `d647f34b…`.

Before deploying to a clinic, record one **live clinical report** and one **live Rx report** at these digests (these are paid model calls). Until then, production chat and intake are unavailable and Ask Rx stays disabled.

### Findings filed

| Finding | Issue | Severity |
| --- | --- | --- |
| F1b: Rx agent sessions still lock `agent-home/settings.json` | #274 | Important (P2; changes the Rx digest) |
| H1: no database cutover procedure for releases that change the migration history | #275 | Important (P1; input to HA-06 #182) |
| N1: the guard misses writes by programs other than Node | #276 | Nit |
| N2: concurrent drain commands can drain every replica | #277 | Nit |
| N4: the `thinkingLevel` key is ignored by Pi (pre-existing) | #278 | Nit |
| #252 developer's nit: a malformed registry file prints an uncaught stack trace | #279 | Nit |
| N3: a signature without a `keyId` now fails closed, even in legacy one-key mode | Not filed: every signer since #18 writes a `keyId` | Nit |
