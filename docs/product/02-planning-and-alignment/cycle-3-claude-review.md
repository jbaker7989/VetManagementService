# Cycle 3 independent Claude review — #18 software lane, #21 migration, bug #24

Reviewer: the fourth cycle 3 Claude reviewer (task_4d23ae04620e). I did the work myself, with no helpers.
Order of work: I started after all three development lanes had settled and after the initial Codex gates.
Inputs read: AGENTS.md and the constitution, cycle-3-audit-development-plan.md, cycle-3-completion-report.md, specs 009/010/011, the DRAFT aud-018-archive-retention-proposal.md and all cycle 3 production and test code.

## Verdict

- **#24: no defect found.** All three ACs hold under adversarial cross-process checks. My review adds one evidence test and no fix.
- **#21: two contract violations found and fixed with tests written first (RED, then GREEN).**
  - `inventory` and `dry-run` performed the irreversible #15 cutover on an unmigrated volume.
  - The canonical-revision source ignored the per-source caps.
  - The other ACs hold.
- **#18 software lane: four contract violations found and fixed with tests written first (RED, then GREEN).**
  - The exclusive checkpoint lock could be held twice.
  - A hold or disposition case could reach another clinic's evidence.
  - Object reads buffered the whole body before checking its size.
  - A restore could be redirected into clinic state through a symlink.
- **#18 stays OPEN.** None of the following exist: an approved independent target, production identities, an approved retention/hold/disposition policy, an alert owner, or production restore proof. The local Versity fixture proves adapter behaviour and the configured test controls on this host. It is not production immutability and not host-loss independence. Nothing here approves the DRAFT proposal or activates production.
- Because #21 had defects that this review fixed, its Done status should be re-confirmed against this review commit.

## Tested SHA, toolchain and commands

- **Base:** integrated `db6a1f8fea5c1863a603b1edea0e21b6e42dfc22`, which contains all three lanes. The coordinator reports that this production tree is identical to the rebased local HEAD `d379f7b`.
- **Review fixes:** in the commit that adds this file, on branch `jbaker7989/c3-independent-review`.
- **Toolchain:** macOS (darwin), Node v24.20.0, npm 12.1.0, Docker 29.10.1, and the pinned Versity gateway v1.12.0 provider fixture.

Logs are in `three-cycle-evidence/cycle3-claude-review-*.log`.

| Run | Command | Result |
|---|---|---|
| Baseline, full Node | `npm test` | 278/278 pass, 0 fail, 0 skip (`baseline-node`) |
| Baseline, real provider | `npm run test:archive` | 12/12 pass, 0 skip; container built, run and removed (`baseline-archive`) |
| RED, review Node tests | `node --test test/cycle3-claude-review.test.js` | 7 tests: 5 fail for the expected reasons, 2 pass as evidence (`red-node`) |
| RED, review provider tests | `npm run test:archive` | 14 tests: 12 pass; both new review tests fail for the expected reasons (`red-archive`) |
| RED, second round | `--test-name-pattern "symlink\|canonical legacy revisions over"` | 2 of 2 fail for the expected reasons (`red2-node`) |
| GREEN, focused | review, archive-unit, legacy-history-*, bug24 | 41/41 (`green-focused`) |
| GREEN, full Node | `npm test` | **287/287**, 0 fail, 0 skip (`green-node`) |
| GREEN, real provider | `npm run test:archive` | **14/14**, 0 skip; container removed (`green-archive`) |
| Lock stability | stale-lock test repeated 5×; raw 30-trial probe | 5/5 pass; multiple holders in 0 of 30 trials, against 18 of 30 before the fix (`lock-repeat`) |

**Not rerun by this review:**
- `npm run test:docker` and `npm run test:browser`. My changes touch no server entry, HTTP route, storage authority or UI. They are confined to operator CLIs and their libraries: `lib/archive/*`, `lib/legacyHistoryImport.js` and `scripts/archive.js`.
- `test/docker/docker.docker.test.js`. The CI worker owns it (PR26 fixture), and I did not edit it.

Codex should run its Docker and browser gates on the integrated tree that includes this commit.

## Findings (all fixed; RED test, then GREEN)

### #21 legacy history import

**R21-1 — Read-only modes mutated an unmigrated volume.**
- *Impact:* `inventory`, `dry-run` or `apply` against a volume with legacy JSON but no authority performed the full #15 cutover before reporting `CLINIC_UNBOUND`. It created `vetscribe.sqlite`, the `.storage-authority` marker, a `backups/legacy-import-*` copy and an unbound `storage.migrate` event. This violated "dry-run writes nothing" and "refuse before any write", and it moved the cutover outside the deployment's bound-volume path.
- *Fix:* the library now refuses with `AUTHORITY_ABSENT` before opening the store. `check-ids` already behaved correctly.
- *Tests:* `C3R #21 e2e` (CLI, all three modes) and `C3R #21 integration`.

**R21-2 — The canonical-revision source bypassed the per-source caps.**
- *Impact:* the authority's legacy revisions were exempt from the `maxRows` and `maxBytes` caps (C3).
- *Fix:* the caps now apply to that source, which refuses before any write.
- *Test:* `C3R #21 integration (real SQLite): canonical legacy revisions over the per-source row cap ...`.

### #18 archive software lane

**R18-1 — The exclusive checkpoint lock could be held twice (SW-5).**
- *Impact:* when a stale lock from a dead archiver existed, concurrent archivers each removed and recreated the lock. Two or more processes held the "exclusive" lock in 18 of 30 trials with real processes.
- *Fix:* reclaim is serialized through an exclusive `<clinic>.lock.reclaim` file, and the holder is re-read under it. A reclaim file left by a crash fails safe (`ARCHIVE_LOCKED`); the runbook covers this. A live holder is never reclaimed.
- *Test:* `C3R #18 integration (real processes) ...`.

**R18-2 — Hold and disposition cases were not bound to the clinic (SW-12).**
- *Impact:* the hold and disposer identities are bucket-wide, and a case could name any key. Against the real provider, north's operator CLI placed a legal hold ON a version belonging to south. Disposition could likewise target another clinic's expired versions.
- *Fix:* every object must match `KEY_PATTERN` with the policy prefix, the configured clinic and the declared class. An absent clinic is refused, and the CLI passes `config.clinicId`.
- *Tests:* `C3R #18 unit` and the real-provider test `C3R archive-cli: a hold case cannot place or release a legal hold on another clinic's ...`.
- *Existing tests changed (explicit reopen):* two existing tests used arbitrary keys (`k1`, `synthetic/expiring.json`) and no clinic. They now use clinic batch keys and pass `clinicId: "north"`. No assertion was weakened.

**R18-3 — The size bound was checked after allocation (finite IO).**
- *Impact:* `readVersion` buffered the entire object before checking its 32 MiB cap. With the real AWS SDK against a loopback server, it downloaded all 128 MiB. A planted oversized object was only reported as `object_unreadable`.
- *Fix:*
  - A declared length over the cap is refused without reading the body.
  - An undeclared or understated length is streamed with a running cap, and the connection is abandoned at the cap.
  - `verify` checks the inventory size before any GET and reports `object_too_large`.
  - The cap now lives in the provider-neutral `port.js`.
- *Tests:* `C3R #18 integration (real HTTP + AWS SDK)` and the real-provider test `C3R archive-provider: an oversized object planted ...`. The second also proves that `reconcile` quarantines.

**R18-4 — A symlink could redirect a restore into clinic state (SW-10).**
- *Impact:* the destination check was lexical only. A symlink outside the data directory pointing to an empty directory inside it was accepted, and the restore went on to read the archive.
- *Fix:* physical (realpath) locations of the destination and the forbidden paths are compared as well.
- *Test:* `C3R #18 integration (real filesystem) ...`.

## Acceptance-criterion review (adversarial checks executed)

### #24

- **24-A:** I reviewed the single `BEGIN IMMEDIATE` decide-and-write path. The existing real two-process, close-race and two-server HTTP tests pass.
- **24-B:** new test with two real processes:
  - Retrying the same request ID concurrently commits exactly once; the other attempt replays the stored result.
  - The same request ID from a different principal returns 409 and commits nothing.
  - Lease fencing (`assertHolds` inside the transaction), the audit-outage rollback trigger test, clear-with-no-visit 400, reason 400, unknown vet 400 and missing patient 404 are preserved.
- **24-C:** the existing E2E with two spawned servers passes. HTTP request IDs are per request, as documented; no client idempotency key is claimed.

### #21

- **A1–A5:** I checked inventory, stable identity, ledger dedupe across renamed, appended and overlapping sources, crash/restart/rollback, collisions and the trusted-only import surface.
  - `importLegacyAuditBatch` rebuilds each event and requires it to be deep-equal to the input, with the bound clinic and a matching row identity.
  - The import is not reachable over HTTP or through `appendAuditEvent`.
- **B1–B5:**
  - Original time is kept; "now" is never substituted; future and post-cutoff rows are rejected.
  - Provenance is closed-vocabulary and re-validated on read.
  - Identity is kept only for cutover-verified sources.
  - History, export and CSV projection are covered by the existing OIDC/HTTP E2E.
- **C1–C4:** reconciliation is enforced per source and in total, and the summary event is re-checked. Sensitive values are excluded. `SOURCE_CHANGED` is checked after the streamed hash and again before apply. The R21-1 and R21-2 fixes complete C3/C4.
- **R1–R3:** I injected a non-token ID into a real authority. `check-ids` reports counts and positions only, with exit code 2, and values are never printed. Readiness fails closed, as the existing E2E shows.

### #18 software requirements

- **SW-1, SW-6:** the projection allowlist, unbound-legacy null clinic and cross-clinic refusal behave as specified. I found no API path that commits a null-clinic event after binding.
- **SW-2, SW-3:** signatures, hashes, chains and coverage are checked. Delete markers and extra versions are flagged.
- **SW-4, SW-5:** the writer is PutObject-only and a 412 leads to operator reconcile.
  - The exact pending body is persisted before sending.
  - A new unit test confirms that a partial-prefix acknowledgement under another key, a mismatched pending object, source mismatch and an archive behind the checkpoint all quarantine.
  - The lock is fixed (R18-1).
- **SW-7, SW-8:** errors are generic codes. Retries are finite. Backlog alerts were observed through the real loopback webhook test.
- **SW-9:** real 403s for out-of-role operations by the writer and verifier, re-run on the provider.
- **SW-10:** fixed (R18-4).
- **SW-11:** draft and test-in-production policies are refused, both in the unit test and at the CLI.
- **SW-12:** fixed (R18-2).
- **Archive and #21 compatibility:** the existing real-provider E2E (import, then archive, reconcile, verify and restore) passes.

## Residual observations (not contract violations; recorded, not waved away)

- **Hold and disposition approvals** are self-declared strings in a case file. Two distinct names are required, but they are not authenticated. The disposition certificate is printed, not durably recorded. After an authorized disposition, `verify` will report gaps. All of this belongs to the unapproved #18 policy and keeps #18 open.
- **Test-policy refusal in production** relies on `NODE_ENV=production`. The production Dockerfile sets it; an operator running the CLI elsewhere must not point a synthetic test policy at a real bucket.
- **Imported field names** must match the identifier pattern (`FIELD_NAME_PATTERN`) but are not checked against a schema allowlist. Legacy records could carry arbitrary keys. C2 promises allowlisted metadata keys and field names (not values), so this is defensible, but a schema allowlist would be stricter. One existing approved expectation includes `notes`.
- **Run memory:**
  - One import run holds every candidate. Its declared bound is 64 sources × the per-source row cap.
  - Every existing event ID is loaded into memory.
  - `verify` and `restore` hold the whole verified archive in memory.
  - All of these are finite, but large clinics need streaming before production sizing.
- **Archive classification:** a legacy activity action that no policy rule matches halts the archive (unclassified backlog and alert) until the approved policy classifies it. This is fail-safe by design.

## Files changed by this review

- **Production fixes:**
  - `lib/legacyHistoryImport.js`
  - `lib/archive/checkpoint.js`
  - `lib/archive/holds.js`
  - `lib/archive/s3Transport.js`
  - `lib/archive/verify.js`
  - `lib/archive/port.js`
  - `lib/archive/errors.js`
  - `lib/archive/restore.js`
  - `scripts/archive.js`
- **New tests:**
  - `test/cycle3-claude-review.test.js`: 9 tests
  - `test/archive/cycle3-claude-review.archive.test.js`: 2 real-provider tests
  - helpers `test/helpers/claude-review-{lock,assign}-child.js`
- **Adjusted tests (R18-2):** `test/archive-unit.test.js` and `test/archive/archive-provider.archive.test.js`.
- **Docs:**
  - `docs/devops/archive-runbook.md`
  - `docs/devops/legacy-history-import.md`
  - reopen maps appended to `specs/009-aud-archive/converge.md`, `specs/010-aud-legacy/converge.md` and `specs/011-bug-assignment-atomic/converge.md`
  - evidence logs

## Remaining gates

- Codex must re-run its independent focused, full Node, Docker, browser and real-provider gates on the integrated tree that includes this commit. The expected Node count is 287 plus the CI worker's 4 new tests.
- #21 should be re-confirmed Done after those gates.
- #18 stays open on its approval and target blockers.
- This review pushed, merged and closed nothing.
