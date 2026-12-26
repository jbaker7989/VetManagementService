# Development plan, round 10 (production readiness part A): #177, #190, #178, #69, #87

**Date:** 2026-12-25 · **Base:** `main` at 650b194 (gap review merged, PR #213) · **Total:** 17 points
**Source:** the "before any real clinic data" step of [`gap-analysis-2026-12-25.md`](gap-analysis-2026-12-25.md)

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #177 | HA-01: ADR: consistency model, availability targets, RPO and RTO | Story, P0, docs | 2 | Claude B |
| 2 | #190 | SEC-03a: Production mode refuses to start without staff identity | Story, P0, security | 3 | Claude A |
| 3 | #178 | HA-02: Use the database clock for leases, expiries and job claims on PostgreSQL | Story, P0 | 5 | Claude C |
| 4 | #69 | SEC: zod 4 upgrade, remaining acceptance tests | Bug, P1, security | 5 | Claude D |
| 5 | #87 | SEC: internal error messages leak to the browser stream, the model and MCP clients | Bug, P2, security | 2 | Claude E |

**Why these.**
- **The stories** are the three P0 items the gap review puts first, before any real clinic data:
  - **#190** closes the anonymous-mode hole: a fresh deployment without clinic sign-in currently runs with no verified prescriber.
  - **#177** fixes the consistency and availability target every later HA story builds toward.
  - **#178** removes the clock-skew risk from every lease, expiry and job claim on PostgreSQL.
- **The bugs** are the open security bugs that can be finished now:
  - **#69** (P1): the zod 4 upgrade is in, but two of its acceptance tests were never written.
  - **#87:** raw internal error text reaches staff, the model and MCP clients.
  - **#68** (P1) is skipped: its last advisory is in `semver`, pinned exactly by pi 1.11, so it's blocked upstream.

## Roles
- **Claude developer workers (A–E):** one per item, all five **in parallel**, each in its own Git worktree. Each builds its item test-first with an SDD folder, and its tests are part of the story.
- **Codex validator:**
  - Merges the five branches onto `r10/integration` in the order above.
  - Executes every test suite.
  - Reviews the whole change for bugs and edge cases.
  - Reports findings with severity; it does not rewrite features.
- **Claude coordinator:** sends review findings back to the developer who owns them, then has Codex re-merge and re-validate. When everything is green, it pushes, opens the PR, waits for CI, merges, and closes the issues with evidence.

## How every developer works (SDD + TDD)
1. **Base:** your branch starts from `origin/main` (650b194). Name it `r10/<issue>-<slug>`.
   - This plan is at `/Users/jbaker/Development/VetManagementSystem/vet-multi-agent/docs/product/02-planning-and-alignment/plan-dev-round-10.md` (branch `r10/plan`).
2. **Spec folder:** `specs/<issue, three digits>-<slug>/` with `spec.md` (the acceptance criteria as numbered ACs), `plan.md`, `tasks.md` and `converge.md` (each AC → the test that proves it).
3. **Failing tests first.** Write unit, integration and end-to-end tests for each AC. Run them, save the failing output to `specs/<…>/evidence/red.log`, then implement.
4. **Green before reporting:**
   - `npm test` **with PostgreSQL**: run a throwaway `postgres:16` container named `vet-pg-r10-<issue>` on `127.0.0.1` with a random port, and set `VET_PG_TEST_URL`.
     - Generate the password with `openssl rand -hex 16`, keep it out of git, and remove the container afterwards.
   - `npm run test:eval -- --replay` and `npm run test:eval -- --suite rx --replay`.
   - `npm run test:browser` for any UI you change.
   - `npm run test:docker` for #190.
   - Use `--test-concurrency=2` if the host is loaded.
5. **Scope.** Edit only the files listed for your item, plus new files. Ask the coordinator (`orca orchestration ask`) before touching anything else.
   - **Pre-authorised, additive only:** new env vars in `.env.example`, and new HTTP routes in `ROUTE_INVENTORY`.
   - **`server.js` and `lib/approvalGate.js` are shared** this round (#190, #178 and #87). Keep your edits small and local to the lines your item needs, so the merges stay clean.
6. **Commit.** Commit locally on your branch; the last commit message ends `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, PR or issue changes.
7. **Never:**
   - print or copy `.env`
   - touch `agent-home/memory/*.json`
   - send personal data to outside services
   - change GitHub settings, labels, secrets or issues
   - commit a database password
8. **Storage rules (from round 9):**
   - Await every `t.op()`, and never nest `authority.write`.
   - Every new storage operation goes on both adapters and in `AUTHORITY_TX_METHODS`, and is covered by `test/storage-contract/authority.test.js`.
9. **`agent-home` changes** (#87, and #190 if it touches the MCP server) must keep both eval replays at their thresholds.
10. **Report** with `worker_done`. Include:
    - the branch and head commit;
    - an AC → test table;
    - the command results;
    - anything you could not do.

## Shared contracts

**K1: Operating mode (#190 owns).**
- `VET_MODE` is `development` or `production`.
  - The Docker image sets `ENV VET_MODE=production`.
  - `.env.example` documents it as required, with `development` for local work.
- A missing or unknown value refuses to start, with a value-free message naming the variable.
- Test helpers that start the server set `VET_MODE=development` unless a test is about production mode.
- `lib/startupChecks.js` exports `operatingMode(env)` for other modules to read; nobody else parses `VET_MODE`.

**K2: Database time (#178 owns).**
- Every authority transaction gets `t.now()`, returning epoch milliseconds:
  - **PostgreSQL:** the database's clock, read once per transaction with `SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint` and cached for that transaction.
  - **SQLite:** `Date.now()`.
- Callers that decide leases, expiries or claims inside a transaction use `t.now()`, never their injected `now`. The injected `now` stays only for SQLite tests and for values no other replica compares.

**K3: Public errors (#87 owns).**
- New `lib/publicError.js` exports:
  - `publicMessage(err, fallback)`: returns `err.message` only when `err.expose === true` or `err.code` is in a closed allowlist (for example `PRESCRIPTION_RECORD_INCOMPLETE`, `TOOL_LIMIT`, `VALIDATION`). Otherwise it returns the fixed fallback.
  - `reasonCode(err)`: a closed set of codes for `logError`.
- Other items that add error paths this round (#190, #178) throw errors that carry `expose: true` with a value-free message when staff should see the text.

## Stories

### #177 HA-01: Consistency and availability ADR (Claude B, 2 pts)
**What to build:**
- **The ADR:** `docs/devops/adr-ha-01-consistency-and-availability.md`, with status, context, decision, consequences and alternatives considered.
- **The CAP decision:**
  - Clinical writes are consistent and fail closed under a partition.
  - There is one PostgreSQL primary, with serializable transactions.
  - "Partition tolerant" means correct behaviour and automatic recovery, not accepting writes on both sides of a split.
  - Use the wording in the gap analysis (finding 1, "Consistency decision").
- **Per-dependency behaviour** — one table: what fails, what staff see, what keeps working, and how it recovers.
  - **PostgreSQL unreachable or failing over:** clinical reads and writes return 503, with a clear "records unavailable, nothing was saved" message. Nothing is cached for writing later. Readiness fails.
  - **OIDC provider down:** existing sessions continue until they expire; new sign-ins fail with a clear message.
  - **Model provider down:** traffic fails over to the second provider or region. If all are down, chat, intake and Ask Rx are unavailable, deterministic screens keep working and draft jobs retry (HA-09, #185).
  - **Archive storage down:** batches queue in the database and an alert is raised. Retention deletes nothing.
  - **Mail or delivery down:** messages stay in the outbox.
  - **FDA source down:** the active catalog version stays, and catalog-age warnings apply.
- **Targets** (decided by the product owner on 2026-12-25):
  - **Scope:** the whole service, AI features included, 24×7, measured monthly.
    - Measured as successful requests, plus a 30-second synthetic probe.
    - A whole-region loss is excluded and covered by disaster recovery.
  - **Availability:** 99.99% monthly, about 4 minutes 23 seconds of downtime a month (52.6 minutes a year).
    - Maintenance is not excluded, so deploys and migrations must cause no downtime (HA-05, HA-06).
  - **Restore and detect times:**
    - MTTR ≤ 5 minutes, and ≤ 2 minutes for automated failover.
    - MTTD ≤ 1 minute.
    - MTTA (on-call acknowledges) ≤ 5 minutes.
    - MTBF between user-facing incidents ≥ 35 days.
  - **Clinic database:**
    - RTO ≤ 2 minutes, through automatic failover to an asynchronous standby in another zone (HA-07).
    - RPO ≤ 5 minutes for committed writes: replication lag is alerted and bounded, with continuous WAL archiving (#145).
    - Point-in-time recovery covers 35 days, with a restore drill every quarter.
  - **App servers:** at least 3 replicas across 3 zones; losing one costs no downtime (RTO 0).
  - **Region disaster (outside the SLO):** RTO ≤ 1 hour, RPO ≤ 5 minutes, recovering into a second region from the WAL archive.
  - **Archive:** RPO 24 hours (daily batch); RTO 4 hours.
  - **AI features at 99.99%:**
    - At least two model providers or regions, with automatic failover.
    - Each Ask Rx and clinical model must pass its live evaluation before it can serve.
    - If every provider is down, deterministic screens and approvals keep working, and that time counts against the budget.
    - This is new scope: list it as a gap, with a proposed story.
  - **Latency:**
    - Reads p95 < 300 ms.
    - Saves and approvals p95 < 500 ms, p99 < 1 s.
  - **Deploys:** rollback ≤ 2 minutes; change failure rate under 5%.
  - **Capacity:** N+1 at peak, with about 50% CPU headroom.
  - **Error budget policy:** when the monthly budget is spent, feature releases pause for reliability work.
  - **Gap statement:** today's single-replica deployment does not meet these targets. Name the stories that close the gap: HA-02 to HA-08, OBS-01 to OBS-04, #145, and the AI-failover gap above.
- **Story mapping:** for each HA-02 to HA-09 story, the property it delivers.

**Runbook:** replace the "Single replica" constraint (`docs/devops/production-runbook.md`, around line 543) with a short pointer to the ADR and HA-02 to HA-07. Keep the factual warning that two app containers must not share one SQLite volume.

**Gap analysis:** in `gap-analysis-2026-12-25.md`, mark HA-01 as done with a link to the ADR, and correct the backlog-hygiene list to match the 2026-12-25 check:
- #138, #142 and #131 are closed.
- #57–#63, #68 and #69 remain open, and their comments list what is left.

**Tests:** a documentation test (`test/docs-ha-adr.test.js`) asserts that:
- the ADR exists with every required section and every dependency row;
- the runbook links it;
- each relative Markdown link in the ADR resolves.

**Files:** the ADR (new), `docs/devops/production-runbook.md` (that constraint only), `docs/product/02-planning-and-alignment/gap-analysis-2026-12-25.md` (the HA-01 row and the hygiene list), the test.

### #190 SEC-03a: Production mode (Claude A, 3 pts)
Implement K1.

**Production startup fails** (`lib/startupChecks.js`) unless all of these are true:
- `VET_CLINIC_ID` is set.
- Staff OIDC is fully configured: `VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`, `VET_OIDC_REDIRECT_URI`, and the client secret where the client is confidential.
- `VET_STAFF_MEMBERS` is a non-empty, valid staff map.
- `VET_MCP_DIRECT_WRITES` is not enabled.

Every failure reason is listed at once, naming variables but never their values.

**In production these are unavailable, even if code paths are reached:**
- **Anonymous approval:** the approval routes require a verified staff session.
- **Unscoped MCP writes:** `agent-home/mcp/server.js` refuses direct writes when the mode is production.
- **Local-mode prescriber skipping:** the prescriber gate never treats a missing identity as "local".

Each has a test that forces the path in production and gets a refusal.

**Development mode:**
- Startup logs one prominent warning line: "VetScribe is running in DEVELOPMENT mode: not for real clinic data".
- `GET /api/config` (or the existing config or status route; add a `ROUTE_INVENTORY` entry if new) returns `{ mode }`.
- The UI shows a persistent banner: "Development mode: not for real clinic data". Add a browser test.

**Deploy files:**
- `Dockerfile`: `ENV VET_MODE=production`.
- `docker-compose.yml`: explicit `VET_MODE=development` for local compose.
- `docker-compose.deploy.yml`: production.
- The Docker tests that run the image without OIDC set `VET_MODE=development`.
- A new Docker test proves the image refuses to start in production without staff identity.

**Docs:** add the mode table to the production runbook's configuration section, and to `docs/security/aud-001-oidc-setup.md`.

**Files:** `lib/startupChecks.js`, `server.js` (startup wiring and config route only), `lib/prescriberGate.js` and `lib/approvalGate.js` (the identity checks only), `agent-home/mcp/server.js` (the direct-write refusal only), `public/index.html`, `public/app.js` (banner), `Dockerfile`, `docker-compose*.yml`, `.env.example`, `test/helpers/*` (env), `test/docker/*`, `docs/devops/production-runbook.md` (configuration section), `docs/security/aud-001-oidc-setup.md`, tests.

### #178 HA-02: Database clock (Claude C, 5 pts)
Implement K2.

**Use `t.now()`** in:
- `lib/durableState.js`: claim, transition and expiry checks, for staff sessions, OIDC states, chat sessions, pending intakes and approvals, and proposal outcomes.
- `lib/leases.js`: acquire, renew and steal decisions. Remove the "share a host clock" assumption from the comments.
- `lib/agents/jobs.js`: claim, lease-until and staleness. Keep the 1 and 5 minute backoff.
- `lib/approvalGate.js`: approval expiry, where it is decided against stored state.
- The rate-limit windows, if they compare stored timestamps.

**Skew reporting:**
- On the existing recovery interval, sample `dbNow − Date.now()` on PostgreSQL.
- `GET /health` includes `clock: { source: "database"|"host", skewMs }`.
- Above `VET_CLOCK_SKEW_WARN_MS` (default 2000, added to `.env.example`), log a warning with the rounded skew, at most once per 10 minutes.
- Skew never fails readiness.

**Contract test** (`test/storage-contract/clock-skew.test.js`, PostgreSQL only, skipped clearly without `VET_PG_TEST_URL`):
- Two clients use the same database, with injected host clocks of −5 and +5 minutes.
- **Leases:** the slow client cannot steal a lease the fast one holds; neither ever sees two holders.
- **Sessions:** a staff session created by one is not expired early by the other.
- **Jobs:** a job leased by one is not claimed by the other before the database-time lease ends.
- **Approvals:** expiry follows database time.
- A SQLite case shows the host clock is still used.

**Files:**
- `lib/storage/authorityPort.js`, `lib/storage/postgresAuthority.js` and `lib/storage/sqliteAuthority.js` (`t.now()`);
- `lib/durableState.js`, `lib/leases.js`, `lib/agents/jobs.js`;
- `lib/approvalGate.js` (the expiry comparison only);
- `lib/rateLimiter.js` (only if it compares stored times);
- `server.js` (the health field and the sampling hook only);
- `.env.example`;
- `test/storage-contract/*`, tests.

> **Note:** #177's ADR is written in parallel, using the decision in this plan. Cite it as `docs/devops/adr-ha-01-consistency-and-availability.md`.

### #69 Bug: zod 4 remaining acceptance tests (Claude D, 5 pts)
zod is already 4.6.7 (Dependabot #117). The work left, from the comment on #69:
- **Tool schema snapshots:**
  - Record the JSON Schema the agent sees for `upsert_patient` and `upsert_visit`, produced by the same conversion the runtime uses (find it in `lib/tools.js`), plus the MCP tools in `agent-home/mcp/server.js`. Store them as `test/fixtures/tool-schemas/*.json`.
  - A test fails on any difference and prints a diff, with a one-line instruction for intentional updates (`UPDATE_TOOL_SCHEMAS=1`).
  - In `converge.md`, note that a before/after comparison against zod 3 is no longer possible, because the upgrade predates this test. The snapshot is the new baseline. Check the office-charge and cents rules survive in the converted schema, or are enforced in code after it.
- **Oversized collections:** for each zod-validated array that takes untrusted input (upload rows, cost lines, medications, treatment log, and the MCP and tool inputs), test that an oversized input (100,000 items) is rejected:
  - by its `.max()` limit;
  - within 2 seconds;
  - with heap growth under 256 MB (`process.memoryUsage()` after `global.gc` where available; run that test with `--expose-gc`).
  - Also test that the HTTP body limit rejects the same payload before validation.
  - If any array lacks a `.max()`, add one that matches the documented limits, and note it.
- **Audit:** `npm audit --omit=dev` shows no zod advisory. Save the output to evidence.

**Files:** `lib/schema.js` and `agent-home/mcp/server.js` (only to add missing `.max()` limits), `test/fixtures/tool-schemas/` (new), tests.

### #87 Bug: public errors only (Claude E, 2 pts)
Implement K3 at the four places in the issue. Line numbers have moved, so search for `err.message`:
- `server.js`: the chat, upload and upload-confirm NDJSON `type: "error"` sends.
- `lib/approvalGate.js`: the `saving failed: …` tool result returned to the model.
- `agent-home/mcp/server.js`: `errorResult`.
- `lib/intake.js`: rejected-row errors. Validation (zod) messages still show; any other error becomes "this row could not be read".

Search the rest of `server.js`, `lib/` and `agent-home/mcp/` for other `err.message` reaching a response, the model or an MCP client, and list each one in `converge.md`: fixed, or already safe and why.

**Tests:**
- A store that throws `new Error("SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error")` produces the generic message in:
  - the NDJSON stream for chat, upload and confirm;
  - the approval tool result the model receives;
  - the MCP tool result;
  - the upload row summary.
- None of them contains the path or `SQLITE_IOERR`.
- `logError` receives the reason code.
- Exposed and allowlisted errors still show their message.

**Files:** `lib/publicError.js` (new), `server.js` (those error sends only), `lib/approvalGate.js` (that message only), `agent-home/mcp/server.js` (`errorResult` only), `lib/intake.js`, tests.

## Validation (Codex)
1. **Integrate:** create `r10/integration` from `r10/plan` and merge the five branches in order: #177 → #190 → #178 → #69 → #87. Resolve conflicts in the shared files (`server.js`, `lib/approvalGate.js`, `.env.example`, `ROUTE_INVENTORY`, the adapters) by keeping both changes. Report each resolution.
2. **Execute** on the merged head, saving each log under `specs/round-10-validation/`:
   - `npm ci`;
   - `npm test` with PostgreSQL 16 (throwaway container, generated password);
   - `npm test` without PostgreSQL;
   - `npm run test:browser`;
   - `npm run test:docker`;
   - `npm run test:archive`;
   - both eval replays;
   - `actionlint`;
   - `node scripts/audit-gate.js`;
   - `git diff --check`.
3. **Review** the whole diff against `origin/main` for bugs and edge cases, especially:
   - **Production mode:** can any path still approve, prescribe or write without a verified identity? Do the dev and test defaults leak into the image?
   - **Database clock:** is any lease, expiry or claim decision still made on the host clock on PostgreSQL? Is `t.now()` read inside the same transaction as the write? What happens on a transaction retry?
   - **Error text:** does any internal text still reach staff, the model or MCP? Did a useful validation message become generic by mistake?
   - **Tests:** do the new tests really fail without the change? Spot-check by reverting one hunk per item.
4. **Report** with `worker_done`, including:
   - the integration head;
   - the command table, with pass and fail counts;
   - findings, each with severity (blocker, important, nit), file and line, a failure scenario, and the owning item.

   Commit the validation folder on `r10/integration`. Don't fix feature code: the coordinator routes fixes to the developers, and Codex re-merges and re-runs.

## Done
When Codex reports no blocker or important findings and every suite passes:
1. Fill in the Results section below.
2. Tick the acceptance criteria on each issue.
3. Push `r10/integration`, open the PR and wait for CI (test, eval, docker, audit).
4. Merge, and close #177, #190, #178, #69 and #87 with evidence comments.
5. The PR asks the product owner to confirm the HA-01 targets.

## Risks
- **Requiring `VET_MODE` breaks any script or test that starts the server without it.** K1 makes the test helpers set it. Codex runs every suite, including Docker, to catch misses.
- **Three items edit `server.js` and `lib/approvalGate.js`.** The edits are kept local, and Codex merges in a fixed order.
- **Reading the database clock adds one query per write transaction on PostgreSQL.** It is cached per transaction. #143 measures performance later.

## Results
**Developers:** five Claude developer workers built the five items in parallel, test-first, each with an SDD folder under `specs/`.

**Validation:** the Codex validator merged them onto `r10/integration` in plan order and validated in seven passes. Each finding went back to the developer who owned it, with a reproduction script, and was fixed test-first. Full evidence: `specs/round-10-validation/converge.md`.

| Check (final merged head) | Result |
|---|---|
| `npm test` with PostgreSQL 16 | 1,448 pass, 0 fail, 0 skipped |
| `npm test` without PostgreSQL | 1,361 pass, 0 fail, 23 skipped (PostgreSQL-only) |
| Browser | 53 / 53 |
| Docker | 28 / 28 |
| Archive | 16 pass, 1 skipped (PostgreSQL-only) |
| Clinical eval replay | 36 cases, capture and safety 100% |
| Rx eval replay | 24 cases, all thresholds 100% |
| `actionlint`, audit gate, `git diff --check origin/main...HEAD` | Pass |

**Findings and fixes:**

| ID | Severity | Item | Finding | Fix |
|---|---|---|---|---|
| F1 | Blocker | #190 | MCP `bulk_intake` saved rows with no identity in production or with no mode set | Refused without a clinic identity unless `VET_MODE=development` |
| F2 | Important | #178 | An absolute OIDC deadline was rebased, so on a slow host a session outlived its token | Explicit `ttlMs` and `notAfter`; the expiry check is on database time |
| F3 | Important | #87 | A store read failure before a proposal reached the model as raw text | Every tool rejection goes through `publicMessage` |
| F4 | Nit | #190 | The development fallback applied to any caller | Development only under the Node test runner |
| F5 | Nit | #178 | `Retry-After` used the host clock | Uses the transaction time |
| N1 | Important | #178 | The OIDC library refused a live token on a fast host | The database clock offset goes to openid-client's `clockSkew`; `iat` is checked on database time |
| N2, N5 | Nit | #87, #177, #190 | Trailing whitespace in evidence logs | Stripped |
| N3 | Important | #190 | A `Production`/`PRODUCTION` environment name bypassed the deploy guard | Development is allowed only for `staging` and `dev`, compared case-insensitively |
| N4 | Important | #190 | Old `export`/spaced `VET_MODE` lines survived in the VM `.env` | Every Compose-readable form is replaced |
| N6 | Important | #190 | A byte-order mark hid an old assignment from the check | BOM and CRLF are stripped; the mode is verified with `docker compose config` |
| N7 | Important | #190 | An interruption could leave an unchecked `.env` | The candidate is verified before one atomic `mv`; there is no restore path |
| N8 | Important | #190 | `COMPOSE_*` login variables could change what the final deploy read | They are unset, with explicit `-f` and `--env-file` on every Compose call |
| N9 | Important | #190 | A broad `\|\| true` hid a normalisation failure and dropped settings | `PIPESTATUS` is checked and non-managed key names must match |
| N10 | Nit | #190 | The runbook said "three" managed settings | Corrected to four at release |
| N11 | Nit | pre-existing (#139 test) | A 50 ms timer in `durable-state-integration` flaked under load once | Passed alone and in the full rerun; left as a follow-up |

**Product owner decisions this round:**
- **HA-01 targets:** 99.99% monthly, 24×7, for the whole service including AI. Region loss is excluded.
  - Database: RTO of 2 minutes or less, and RPO of 5 minutes or less with an asynchronous standby.
  - The full table is in the ADR.
- **HA-10 (#214):** filed. The second AI provider is the OpenAI API, scheduled first in round 11.
- **Staging:** `VET_MODE=development`, set as a GitHub Environment variable. Staging has no server yet (`DEPLOY_HOST` unset).

**Follow-ups:**
- N11: the test timer.
- The callers of `sessionRegistry`, `pendingStore`, `integrationProposals` and the OIDC state put could move to `ttlMs`. Optional, because they are correct today.
- #68 stays blocked upstream.
