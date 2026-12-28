# VetScribe development plan for round 20

**Base:** `origin/main` at `d668d31` (rounds 19, 21 and 22 merged; rebased from `d4f3256` before Codex resumed, because the first start hit the Codex usage limit before any work)
**Scope:** three stories and one bug story, in priority order
**Estimate:** 10 points (9 for the stories, 1 for the bug)
**Developers:** Codex. There are three workers, because #182 and #275 share one. **Validator:** Claude. **Coordinator:** this session, which handles all GitHub work.

## How the items were chosen

As in round 19, open stories are ranked by the priority of their feature, then their own priority, then dependencies.

- **#182 HA-06** was blocked by #181, which shipped in round 19.
- **#275 HA-06a** is the round 19 finding H1, and its subject is HA-06's cutover.
- **#193 SEC-03d** is the next unblocked story in the P0 feature SEC-003.
- **#93** is the oldest open bug that is free. The P1 bugs not taken by rounds 17 and 18 all need a paid live evaluation (#68, #39).

The exclusions from round 19 still hold:
- rounds 17 and 18 in the other session;
- P0 stories blocked on the owner or on paid evaluations (#164, #43, #163, #167);
- work that needs a staging environment or an outside party (#145, #183, #195).

#184 HA-08 (8 points) is held for a later round so that each story stays small.

| Order | Issue | Type | Priority | Points | Working area | Worker |
| ---: | --- | --- | --- | ---: | --- | --- |
| 1 | [#182](https://github.com/jbaker7989/VetManagementService/issues/182) HA-06: Backward-compatible database migrations for rolling deploys | Story | P1 (feature P0) | 3 | The PostgreSQL migration runner and `ready()`, CI, `scripts/rolling-deploy.js` preflight | A |
| 2 | [#275](https://github.com/jbaker7989/VetManagementService/issues/275) HA-06a: Database cutover procedure for releases that change the migration history | Story | P1 (feature P0) | 3 | The runbook, a cutover script, and a Docker test | A (after #182) |
| 3 | [#193](https://github.com/jbaker7989/VetManagementService/issues/193) SEC-03d: Model-provider data governance | Story | P1 (feature P0) | 3 | A per-agent data inventory, a prompt field guard, provider startup checks, the privacy note | B |
| 4 | [#93](https://github.com/jbaker7989/VetManagementService/issues/93) Visit history entries show the visit id instead of a date | Bug | P2 | 1 | `public/app.js` and a browser test | C |

**One worker for #182 and #275.** Both change the migration runner, `scripts/rolling-deploy.js` and the same runbook section, so running them in parallel would conflict. Worker A does #182 first, then #275 on the same branch, with separate spec folders and separate commits.

## Workflow and handoff

This is the round 19 process, with the lighter test gates adopted partway through round 19.

1. **Set up.** Each Codex developer works in its own new worktree from `r20/plan`, on the branch `r20/<issue>-<slug>`. Read first:
   - `AGENTS.md`;
   - `.specify/memory/constitution.md`;
   - the live issue (`gh issue view <n>`, read-only);
   - this plan.
2. **Specify first (SDD).** Write `specs/<issue>-<slug>/` with:
   - `spec.md` (the ACs verbatim with IDs);
   - `clarify.md`;
   - `plan.md`;
   - `tasks.md`;
   - `analysis.md`;
   - `converge.md` (each AC mapped to its tests and evidence).

   Keep `clarify.md`, `plan.md` and `analysis.md` short: decisions and checks, not prose.
3. **Test first (TDD).** Write the failing unit, integration and end-to-end tests for each AC, and commit them alone as `test: red tests for #<n>`. Save that failing run to `evidence/red.log`. Then implement, and save the passing run to `evidence/green.log`.
4. **Targeted gates only.** Run your new and changed test files, plus the existing test files of the modules you touched. Use `VET_PG_TEST_URL` with one throwaway PostgreSQL 16 container only where a test needs it, and remove the container afterwards. Also run `node scripts/audit-gate.js` and `git diff --check r20/plan...HEAD`.
   - Run commands in the foreground with a timeout, and don't sleep-poll.
   - Don't run the full suite, the eval replays, the browser suite or the Docker suite. The validator runs each full suite once on the integration branch.
   - **The exceptions are the tests for your own ACs.** Worker A runs its own new Docker tests with `node --test <file>`, and worker C runs its own browser test file.
   - Record the commands and counts in `evidence/gates.log`.
5. **Hand back.**
   - Commit on your branch, ending each commit message with the co-author line in your spec.
   - Don't push, open PRs or edit GitHub issues.
   - Report with `worker_done`: the branch and head SHA, a table mapping each AC to its tests, the red and green evidence, the gate counts, the files you changed outside your area, and any finding you didn't fix.

### Rules for every worker

- Use synthetic data only.
- Never read or print `.env` or `agent-home/memory/*.json`.
- Make no paid model calls and use no API keys.
- Don't change GitHub settings, labels, secrets or issues.
- Never commit a password, private key or token.
- Stay inside your area. Don't weaken or delete existing tests.
- **Behaviour digests:** changing a clinical or Rx digest input (agent prompts, skills, `agent-home/settings.json`, `lib/tools.js`, `lib/rxAgent.js`, `lib/rx/`) needs a new paid live report. Avoid those files unless an AC requires it, and say so in your report if you change one. #193 is the item most likely to touch them; see its plan.

## Item plans

### 1. #182 HA-06: Backward-compatible database migrations for rolling deploys (3 points, worker A)

**Goal.** Every migration works with both the previous and the new app version, so a rolling deploy (#181) never breaks the replicas still on the old version. CI proves it.

**Acceptance criteria (verbatim)**
- **AC1.** Migrations follow expand-and-contract; a destructive change waits for a later release.
- **AC2.** CI runs the previous release's test suite against the new schema and fails on incompatibility.
- **AC3.** The migration runner records which app versions a schema supports.

**Existing pieces.**
- `migratePostgres` in `lib/storage/postgresAuthority.js` applies `lib/storage/migrations/pg/NNN-*.sql` under an advisory lock, and records `version` and `checksum` in `schema_migrations`.
- `ready()` verifies the applied checksums and never runs DDL.
- #181's `scripts/rolling-deploy.js` preflight refuses an image whose migration history differs.

First record in `clarify.md` exactly what `ready()` does when the database has **more** applied migrations than the image ships (the old app after a new migration). That is the core compatibility case.

**Approach**
- **Expand and contract (AC1).**
  - Add `docs/devops/database-migrations.md`. It sets the rule: a release may only add (tables, nullable columns, indexes created concurrently where possible, new views); renames and drops are split across releases; data backfills are separate and restartable.
  - Add a **static check**, `scripts/check-migrations.js`, run in CI and as a unit test. It fails on destructive statements (`DROP TABLE` or `DROP COLUMN`, `RENAME`, `ALTER … TYPE`, `SET NOT NULL` without a default, `DROP CONSTRAINT`, `TRUNCATE`) in a migration newer than the last released one, unless the file carries a reviewed `-- contract: <release> <reason>` header naming the release it waits for.
  - Existing migrations 001 to 007 are grandfathered by version.
- **Runner records the compatibility window (AC3).**
  - Each migration declares, in a header comment or a sidecar manifest, the oldest app version that still works with it. The runner stores `min_app_version` (and the image version that applied it) in `schema_migrations` or a new `schema_compatibility` table, through a **new expand-only migration, 008 or the next free number**.
  - `ready()` accepts a database with newer migrations when the running app's version is at least the recorded `min_app_version` for every applied migration. Otherwise it refuses with a specific code. The old app can then keep serving during a rolling deploy.
  - Expose the supported range in `/readyz` diagnostics, or a CLI command, without secrets.
  - **Round 17 coordination:** another session's #56 adds its own migration numbered `008`. Pick the next free number when you start, and keep your migration independent so that renumbering at integration is a one-line change. Note this in the report.
- **The previous release's suite against the new schema (AC2).**
  - Add a CI job or script, `scripts/compat-previous-release.sh`. It:
    1. checks out the previous release (the latest `main` merge tag or a configurable ref, defaulting to the merge base with `main` for PRs) into a temporary worktree;
    2. migrates a throwaway PostgreSQL with the **new** branch's migrations;
    3. runs the previous release's storage contract suite and the PostgreSQL end-to-end tests against that database.

    It fails on any incompatibility. Keep it bounded: the contract suite plus `storage-postgres-e2e`, not the whole suite, to control CI time.
  - Wire it into `.github/workflows/ci.yml` as its own job, or as a step of `test`.
- **Rolling deploy preflight.** Update `scripts/rolling-deploy.js` so that an image whose new migrations are all expand-only and compatible goes ahead, and an incompatible one is refused and pointed at #275's cutover procedure.

**Tests**
- **Unit:** the static check accepts additive SQL and rejects each destructive form; the `contract:` header is honoured; the compatibility comparison (equal, older and newer versions, and malformed versions) works.
- **Integration:** with real PostgreSQL, apply migrations N+1 and confirm that an authority built with the N set is `ready()` and serves reads and writes, and that an app below `min_app_version` is refused with the specific code.
- **End-to-end:** the CI compatibility script runs locally against a synthetic previous ref and fails when a planted destructive migration is added. One Docker test shows a rolling deploy across an expand-only migration with zero failed requests, reusing #181's harness.

### 2. #275 HA-06a: Database cutover procedure for releases that change the migration history (3 points, worker A, after #182)

**Goal.** A tested, documented procedure for the release that #182 and #181 refuse to roll: one whose migrations are incompatible with the old version.

**Acceptance criteria (verbatim)**
- **AC1.** The runbook gives the stop, migrate and start order for a changed history, its expected downtime, and how to check `/readyz`.
- **AC2.** It covers rollback when the old image can't serve the new history, either from a restore point or by fixing forward.
- **AC3.** A Docker test runs the procedure and shows the old replicas refused and the new ones ready.

**Approach**
- **The cutover command.** Add `scripts/rolling-deploy.js cutover`, or a separate `scripts/db-cutover.js`. It:
  1. turns on the maintenance response at the proxy, or drains every replica, so staff see a clear "updating" page and API clients get 503 with `Retry-After`;
  2. stops the old replicas;
  3. takes a restore point: `pg_dump` to a timestamped file, or a recorded PITR marker, whichever the deployment supports;
  4. runs the migrator;
  5. starts the new replicas;
  6. waits for `/readyz` on each one;
  7. lifts maintenance.

  Every step is logged without secrets, and the command stops at the first failure with a clear next step.
- **Rollback (AC2).** Document and script both paths:
  - restore from the restore point, then start the old image;
  - fix forward with a new image.

  The command prints which one applies, based on whether a contract migration ran.
- **The runbook (AC1, AC2).** Replace the single sentence at `docs/devops/production-runbook.md` (about line 623) with the procedure, covering:
  - the expected downtime, measured in the Docker test and recorded with the date;
  - how to check `/readyz` and the smoke test;
  - what staff see.
- **Docker test (AC3).** `test/docker/ha06a-cutover.docker.test.js` ships a synthetic incompatible migration in a test-only image or migrations directory (never in `lib/storage/migrations/pg/`), then:
  1. shows that the rolling deploy refuses it;
  2. runs the cutover;
  3. asserts that the old replicas were refused or stopped and the new replicas are ready;
  4. asserts that data written before the cutover is intact;
  5. runs the rollback-from-restore path once.

**Tests**
- **Unit:** the cutover step order and stop-on-failure behaviour, with a fake runner; the choice between rollback paths.
- **Integration:** with real PostgreSQL, take a restore point, migrate and restore.
- **End-to-end:** the Docker test above.

### 3. #193 SEC-03d: Model-provider data governance (3 points, worker B)

**Goal.** A clinic owner can see exactly what each agent sends to the model provider, and a test stops any other field from leaking into prompts or tool results.

**Acceptance criteria (verbatim)**
- **AC1.** A data inventory lists, per agent and context, every field sent to the provider; a test fails if any other field (for example owner contact, billing, staff identity) appears in a prompt or tool result.
- **AC2.** Provider settings for no training and minimum retention are documented and checked at startup where the provider exposes them.
- **AC3.** The clinic-facing privacy note states the provider, region and terms.

**Investigate first and record in `clarify.md`:**
- every path that builds model input: the chat agent and its tools (`lib/tools.js`, `lib/agentSession.js`), intake, Ask Rx (`lib/rxAgent.js`, `lib/rx/`), the specialist agents (`lib/agents/`) and `lib/modelViews.js`, which may already shape patient views for models;
- which provider and model settings exist (`VET_AGENT_PROVIDER`, `VET_AGENT_MODEL`, `lib/agentModel.js`, `docs/devops/`).

**Approach**
- **The inventory (AC1).**
  - Add `docs/security/model-data-inventory.md`, plus a machine-readable twin, `lib/modelDataInventory.js`: a frozen map from each agent and context to the fields it allows (for example `patient.name`, `patient.species`, `visit.reason`, `medication.*`).
  - The document is generated from, or tested against, the module, so the two can't drift.
- **The guard test (AC1).**
  - Add `test/model-data-governance.test.js`. It drives each agent with a recording session or provider stub, using synthetic records that include **canary values** in every field that must not leave: owner email, phone and address, billing amounts, staff IDs and names, DEA numbers, tokens.
  - It asserts that no canary appears in any prompt, system message or tool result sent to the provider, and that every field sent is in the inventory.
  - Use the replay or recorded session machinery. No paid calls.
- **The fix.** If the guard finds a leak, close it at the model view (`lib/modelViews.js`, or the tool result shaping), not in the test.
  - If the fix changes a digest input (`lib/tools.js`, `lib/rxAgent.js`, agent prompts or skills), make it anyway, because it's a security fix. Flag it as a digest change in the report.
  - If the fix needs a product decision (for example, whether the owner's name may go to the model), stop and report that rather than deciding it.
- **Provider settings checked at startup (AC2).**
  - Document, per supported provider, the no-training and retention setting and how it's set: an organisation setting, a request header or a flag.
  - Where the provider exposes the setting through configuration this app controls (for example a header the app sends, or an `env` flag the operator must set to confirm), check it at startup in production mode, and refuse to start, or turn agents off, with a clear message when it isn't confirmed. Follow `lib/startupChecks.js`.
  - Where the provider doesn't expose it, document it as an operator attestation (`VET_MODEL_PROVIDER_NO_TRAINING_CONFIRMED=true`) that production mode requires.
- **The privacy note (AC3).**
  - Add `docs/communication/model-provider-privacy-note.md`, the clinic-facing note in plain language. It covers what is sent, what is not, the provider, the region, retention, training and the terms link.
  - The provider, region and terms are deployment facts. Fill them from configuration and docs already in the repository where they exist. Otherwise leave clearly marked fields for the owner (`[owner to confirm: region]`), and list them in the report. Don't invent a region or terms.

**Tests**
- **Unit:** the inventory is frozen and complete for every registered agent; the startup check for each provider mode (confirmed, missing, false).
- **Integration:** the canary guard through the real tool and model-view code with a recording session.
- **End-to-end:** the real server, a chat turn and an Ask Rx consultation over HTTP with a recording provider stub. The captured outbound requests hold no canary, and production-mode startup without confirmation is refused.

### 4. #93 Visit history entries show the visit id instead of a date (bug, 1 point, worker C)

**Goal.** Visit history entries show a readable date, not `v-0012`.

**Acceptance criteria (verbatim)**
- **AC1.** Use `scheduledAt ?? checkedInAt ?? createdAt`, formatted with the locale date (for example `toLocaleDateString`), and fall back to the id only when there's no date.
- **AC2.** Browser test: a visit with `checkedInAt` shows its date.

**Approach.** Reproduce first: a browser test with a synthetic visit that has `checkedInAt` and no `date` shows the id. Then fix the label in `public/app.js` (the issue cited line 502; find the current line). Put the date choice in a small pure function, so it can be unit-tested without a browser. An invalid date string falls back to the id.

**Tests**
- **Unit:** the date choice and fallback order; an invalid date; a missing date.
- **Integration:** the patient list endpoint returns the fields the client uses, so a renamed field breaks a test.
- **End-to-end:** a browser test with a staff user who has `auditRead` sees the formatted date (and the id for a visit with no date). Run only this browser file locally: `QA_CHROME=... node --test test/browser/<file>`.

## Conflicts and integration order

- **Areas are separate:** worker A covers migrations, deployment scripts, the runbook and Docker tests; worker B covers agents and model views, startup checks and security docs; worker C covers `public/app.js` and a browser test.
- **Possible shared files:** `.github/workflows/ci.yml` (A), `lib/startupChecks.js` (B), `package.json` scripts (A and B).
- **Integration order:**
  1. #93, which is small;
  2. #193, because it may move the behaviour digests and the validator reports that;
  3. #182 and #275, which carry the Docker-heavy changes.
- **Round 17 (the other session):** #56 adds a PostgreSQL migration, also numbered 008. Whichever round merges second renumbers its migration and reruns the compatibility check.

## Independent validation (Claude)

The validator integrates `r20/integration` from `r20/plan` with `git merge --no-ff` of each branch, in the order above.

**Run each suite once**, except PostgreSQL. Record each command, SHA and its counts.
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with a throwaway PostgreSQL 16, twice, the second time under CPU load;
- `npm run test:storage-guard` with PostgreSQL;
- both eval replays;
- the browser suite;
- `npm run test:docker`;
- `npm run test:archive` with PostgreSQL;
- #182's previous-release compatibility script;
- the audit gate, `git diff --check` and actionlint;
- the clinical and Rx behaviour digests against `main` (d4f3256).

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #182: remove the `min_app_version` check, and separately the static destructive-SQL check;
- #275: skip the restore point;
- #193: let one canary field through the model view;
- #93: go back to `v.date || v.id`.

**Edge cases to probe:**
- **#182:** an empty `schema_migrations`; an app version string with a pre-release suffix; two migrators at once; a migration file whose checksum changed after release.
- **#275:** the migrator failing halfway; a restore point that can't be written (disk full, simulated); `/readyz` that never turns green; maintenance mode left on after a crash.
- **#193:** canaries nested in arrays and free text (a visit note that quotes an owner phone number, which is clinical text and allowed or refused per the inventory, recorded as a decision); tool errors that echo inputs; the specialist agents.
- **#93:** time zones around midnight; a `scheduledAt` in the future; the locale.

**Severity:** the same scale as round 19 (blocker, important, nit). Fix blocker and important findings test-first on the integration branch where they're in scope; report the rest.

**Deliverable:** `specs/round-20-validation/converge.md`, with:
- the merge record;
- commands and counts;
- the digests;
- the mutation results;
- a findings table with proposed issue titles and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR from `r20/integration` to `main`, wait for CI and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #182, #275, #193 and #93 with evidence comments and ticked ACs.
4. File the findings as issues.

## Results

Codex developed the items. After the first start hit the Codex usage limit, the round resumed on a plan rebased onto `d668d31`. The independent Claude validator accepted all four items after making its own fixes. It also merged `origin/main` (`a8fac50`, round 23) and resolved round 23's three V8 integration items. The integration head is `f57e280`, with the validated code at `44ada9f`. The full record is in `specs/round-20-validation/converge.md`.

### Decisions made during the round
- **#182 ships in a single release.** The release that introduces the readiness bridge goes out through #275's cutover as a one-time bootstrap, because no clinic is in production yet. The CI previous-release gate treats only the exact pre-bridge readiness rejection as expected, and only while the previous ref has no `MIGRATION_COMPATIBILITY_PROTOCOL` marker. In both modes it still runs the previous release's contract and PostgreSQL e2e suites.
- **#193 follows the clinic owner's privacy policy.**
  - Owner contact details (phone, email, address), staff names and prices never go to the model provider. They are entered locally in structured fields, merged locally, and stripped from the tool results the model reads.
  - Owner names go only to patient lookup and disambiguation, and to dated reminders.
  - Free text is sent as written, with contact and price patterns masked on a best-effort basis.

### What shipped
- **#93:** visit history shows `scheduledAt`, then `checkedInAt`, then `createdAt`, formatted in the browser's locale, and falls back to the ID only when there's no valid date.
  - **V3:** a date-only `scheduledAt` showed the previous day west of UTC. This is fixed.
- **#193: model-provider data governance.**
  - A frozen per-agent inventory of the fields sent to the provider (`lib/modelDataInventory.js` and `docs/security/model-data-inventory.md`).
  - A canary guard test across chat, intake, Ask Rx and the specialist agents.
  - Local entry for chat proposals, full-bill edits and intake.
  - Best-effort free-text redaction (`lib/modelPrivacy.js`).
  - Production startup requires the operator to confirm the provider's no-training and retention settings.
  - A draft clinic-facing privacy note.
- **#182: backward-compatible migrations.**
  - An expand-and-contract policy, enforced by the static check `scripts/check-migrations.js`.
  - A recorded `min_app_version`, applied through migration `009-migration-compatibility.sql`.
  - `ready()` accepts newer compatible migrations.
  - A previous-release compatibility gate in CI (`scripts/compat-previous-release.sh`). It passes 77 of 77 tests in both modes.
- **#275: database cutover.** `scripts/db-cutover.js` runs maintenance, stop, restore point, migrate, start, readiness checks and the end of maintenance. It also handles rollback from the restore point. The runbook documents the procedure, and a Docker test covers it.
  - **V8:** the cutover now uses #277's holder-record lock.

### Verification (validator, at `44ada9f`)

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 1,940 pass, 0 fail, 57 skip |
| `npm test` with PostgreSQL 16 | 2,098 pass, 0 fail, 3 skip. Under 8 busy loops, 2,097 pass and 3 timing flakes fail; those three passed on rerun (44/44). |
| `test:storage-guard` | 2,098 pass. The 2 HA-03 timing flakes passed on rerun (4/4). |
| Clinical replay | 36 of 36, with capture and safety at 100% |
| Rx replay | 24 of 24 |
| Browser, Docker, archive | 66 of 66; 33 of 33 (cutover maintenance took 9,254 ms under load); 19 of 19 |
| Previous-release compatibility | 77 of 77, in legacy mode at `a8fac50` and in bridge mode at HEAD |
| Audit gate, `git diff --check`, actionlint | Clean |

Every required mutation turned its tests red. No field the owner barred reached the model.

**Validator fixes in this round:**
- **V1:** four e2e stubs still sent barred fields.
- **V2:** six settings were missing from `.env.example`.
- **V3:** the date-only `scheduledAt` shift described above.
- **V4:** two required #182 and #275 tests were skipped in CI. CI now supplies the legacy ref marker and the container ID.
- **V8:** the cutover lock, described above.

### Owner actions (release conditions)

1. **Behaviour digests have changed.** Record one live clinical report and one live Rx report (paid) at these values before deploying to a clinic:
   - clinical: `de58dd64…` → `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd`;
   - Rx: `d647f34b…` → `7ad7b2465421fdf43654c8189c135c4c1055829adaf3a68dc5efcca068e54bc0`.

   Until then, production chat and intake are unavailable and Ask Rx stays disabled.
2. **Fill in the clinic privacy note's four deployment facts:** provider, region, retention and terms.
3. **The first deploy of this release uses the cutover procedure** (#275), not a rolling deploy.
4. **#317 (V7, P1):** re-record the two ask-before-writing safety cases under the local-field policy. Do this at the same time as the live reports.

### Findings filed

| Finding | Issue |
| --- | --- |
| V5: #56 must number its migration 010 or later | Comment on #56 |
| V6: flaky lease and TTL timing assertions at load average above 40 | #316 |
| V7: restore the ask-before-writing safety cases (`mustAsk` was lost in two cases) | #317 (P1) |
| V9: the migration check accepts a new unique index on an existing table | #318 |
| V10: widen the free-text contact and price masking | #319 |
