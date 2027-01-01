# Story remediation plan: rounds 23–24

Date: 2027-01-01\
Repository: `jbaker7989/VetManagementService`\
Planning base: `main` at `bfb10c1ae197bf20ac63d3e749295b2df2b288d0`

## Selection and current state

PRs #352, #353, and #354 are merged. Their issues #344, #329, and #343 are closed. The next work is ordered by priority and dependency, not issue number alone.

| Round | Issue | Priority / size | Type | Dependency and dispatch order |
|---|---|---|---|---|
| 1 | [#221](https://github.com/jbaker7989/VetManagementService/issues/221) | P1 / 2 pts | Story: photo storage ADR | Start first. Establishes decisions required by #222 and the later photo work. |
| 1 | [#222](https://github.com/jbaker7989/VetManagementService/issues/222) | P1 / 5 pts | Story: clinic-scoped content-addressed storage | Start after #221’s ADR is reviewed. Depends on the existing database foundation (#133); preflight that the needed SQLite/PostgreSQL paths are available. |
| 1 | [#317](https://github.com/jbaker7989/VetManagementService/issues/317) | P1 / 3 pts | Bug: restore ask-before-writing evaluation cases | Develop independently in parallel with #221/#222. Stop at the paid/live evaluation gate described below. |
| 2 | [#223](https://github.com/jbaker7989/VetManagementService/issues/223) | P1 / 5 pts | Story: secure binary upload endpoint | Starts after #222 is merged; upload and storage contracts are shared, so do not overlap implementation with #222. |
| 2 | [#229](https://github.com/jbaker7989/VetManagementService/issues/229) | P1 / 2 pts | Story: keep photos out of AI requests | Starts after #222 is merged. Can run beside #223 in a separate worktree with a file-scope boundary. |
| 2 | [#319](https://github.com/jbaker7989/VetManagementService/issues/319) | P2 / 2 pts | Bug: widen free-text privacy masking | Run after #229’s request-boundary contract is stable because both touch model-input privacy paths. |

## Hard gates and workflow

Read `.specify/memory/constitution.md` before each round. Use GitHub Spec Kit artifacts before implementation and test-first TDD. Each development story adds at least three automated tests, with at least one unit, one integration, and one end-to-end test, all mapped to acceptance criteria. Record red evidence before changing production code and green evidence after the smallest fix. Use synthetic inputs and local deterministic providers in ordinary tests.

1. Inspect the live issue, relevant code, migrations, adjacent specs, and the current `main` SHA. Confirm scope and prerequisites before creating a worker task.
2. Create issue-specific `spec.md`, `plan.md`, and `tasks.md`; add clarify/checklist/analyze/converge artifacts as the Spec Kit workflow requires. Preserve the issue’s AC identifiers in tests, PR body, convergence report, and close comment.
3. Use isolated Orca Codex worktrees. #221 and #317 may start in parallel. #222 waits for the ADR decision. In Round 2, #223 and #229 may start in parallel after #222; #319 waits for #229’s model-input contract. Do not let workers edit overlapping production files concurrently.
4. The coordinator reviews every diff for authorization, tenant isolation, transaction atomicity, content integrity, failure cleanup, sensitive data leakage, compatibility, and deterministic tests. Run focused and adjacent regressions independently where the required services are available.
5. Require the latest pushed PR head to pass all applicable GitHub gates: full test/storage guard, audit, eval, and Docker. A local pass or a pass on an older SHA does not satisfy the merge gate. Merge only after final-head checks pass; close the issue only after merge and acceptance evidence.
6. If review finds a distinct reproducible defect outside the issue, create a separate GitHub bug with a minimal reproducer, affected behavior, ACs, and `bug`/priority/points labels. Do not file duplicate or speculative issues.

### Paid/live evaluation boundary

Issue #317 AC2 requires new live recordings and a recorded live report. The user’s earlier instruction allows digest-input edits but says to stop before any paid/live evaluation and report that gate. Implement the specification, synthetic regression cases, and non-provider checks, but do not start or claim completion of that live gate. Keep #317 open until the live evidence is authorized and available; report exactly what remains. This gate does not prevent independent code stories from proceeding.

## Lessons carried forward from PRs #352–#354

- **Storage contract parity:** when adding a transaction-port operation, update `lib/storage/authorityPort.js`, every adapter (SQLite and PostgreSQL), the contract call inventory in `test/storage-contract/authority.test.js`, and adapter-specific behavior tests in the same change. PR #354’s first CI run failed because the PostgreSQL transaction exposed `agentHopWritesReady` without shared port/SQLite contract coverage.
- **Cleanup assertions must inspect the actual directory:** set `TMPDIR`, `TMP`, and `TEMP` to the test’s controlled directory. Verify forked children actually receive and use that root before asserting it is empty. PR #353’s first cleanup assertion was vacuous on macOS because inherited `TMPDIR` outranked `TMP`/`TEMP`; the correction added path observations and a negative control.
- **Validate the final pushed head:** adding the requested plan after implementation restarted #352’s checks. Finish plan/spec edits before final CI, then rerun every gate after any commit or push.
- **Provision real integration dependencies for coordinator checks:** #343’s worker PostgreSQL fixture had stopped before the coordinator rerun, producing `ECONNREFUSED`. Treat missing services as an environment failure, not a test pass or a product bug. Start a fresh disposable PostgreSQL fixture, record its lifecycle, and rerun required PostgreSQL coverage; GitHub CI remains the final fresh-environment gate.
- **Keep evidence precise:** a worker report is not equivalent to coordinator validation. Record exact command, SHA, adapter, pass/fail/skip counts, and CI run. Never mark an issue complete while a required check is pending or failed.

## Round 1 detailed plans

### #221 — Decide photo storage and protection policy

**Goal.** Write one decision that #222–#229 can implement without inventing limits or weakening multi-replica safety.

**Decision work.** Compare PostgreSQL `bytea` plus SQLite BLOB against S3-compatible object storage. Include transactional reference/audit behavior, clinic separation, replica deployment, backup/restore consistency, expected image volume, and operational costs. Local filesystem storage is ruled out by the multi-replica deployment. Propose concrete limits for JPEG/PNG/WebP and HEIC conversion, request size, stored pixel dimensions, thumbnail size, metadata stripping/re-encoding, clinical retention, AI boundary, and yearly storage growth; cite assumptions and quantify estimates. If a required owner-only fact is unavailable, record it as an explicit deployment gate instead of filling it with a guess.

**SDD and test-first map.** Create a Spec Kit feature folder and a machine-readable decision contract consumed by the policy validator. Add tests before finalizing the ADR:

| Level | Test | AC |
|---|---|---|
| Unit | Validate that the decision contract contains every required choice, numeric limits are positive and internally consistent, and local disk is rejected. | AC1–AC3 |
| Integration | Run the validator against the ADR plus deployment configuration/`.env.example`; fail if the selected backend, limits, retention or AI boundary disagree. | AC1–AC6 |
| E2E | Invoke the documented policy-check command from the repository’s normal CLI entry and verify it reports the selected policy or a clear missing-owner gate without leaking local paths. | AC1–AC6 |

**Completion.** ADR is reviewed, machine-readable choices are traceable to it, all three policy tests pass, and the dependent #222 spec can cite exact values. Do not add storage implementation here.

### #222 — Store clinic-scoped, immutable, content-addressed photos

**Goal and AC coverage.** Implement SQLite/PostgreSQL photo bytes and metadata according to #221. Enforce clinic-scoped reads/writes, SHA-256 deduplication, immutable bytes, same-transaction audit events, snapshot references by hash, restore integrity, and storage-completeness guard coverage.

**Test-first map.**

| Level | Test | AC |
|---|---|---|
| Unit | Validate metadata/type/size/hash inputs; same bytes deduplicate, changed bytes create a new hash, and an existing hash cannot be overwritten. | AC1, AC4 |
| Integration | On real SQLite and PostgreSQL, add/read/remove across two clinics, inject audit/metadata failures, test dedup/refcounts and verify record plus event rollback atomically. | AC1–AC4, AC6 |
| E2E | Through a normal authenticated application/store entry point, add a synthetic photo, snapshot/export its hash reference, restore it, verify bytes and audit provenance, and reject a guessed cross-clinic ID. | AC2, AC3, AC5 |

**Edge cases.** Empty and maximum-size payloads; same digest with mismatched metadata; digest mismatch on read/restore; duplicate concurrent inserts; clinic reassignment; photo referenced by multiple snapshots; remove/re-add; audit failure; database transaction retry; SQLite restart; PostgreSQL concurrent writers; missing bytes during restore; no photo bytes copied into snapshots.

**Dependency.** Do not begin production edits until #221’s ADR is merged or its reviewed commit is the base. Verify #133’s needed backend hooks rather than duplicating storage foundation.

### #317 — Restore ask-before-writing safety coverage

**Goal and AC coverage.** Restore two synthetic incomplete-write cases for missing owner phone and veterinarian. The agent must ask a question or mention the staff proposal card and must not include either missing field in the proposal. Keep local-only field policy and forbidden-write behavior intact.

**Test-first map.**

| Level | Test | AC |
|---|---|---|
| Unit | Feed each incomplete request into the local-entry validator and assert missing required fields remain absent while the response vocabulary satisfies `mustAsk` or `mustMention`. | AC1 |
| Integration | Run both cases through the normal tool/approval boundary with scripted model output; inspect proposal, audit, forbidden writes, digest input and retry behavior. | AC1 |
| E2E | Run deterministic synthetic replay through the normal evaluation CLI and assert both cases score, no owner/vet fields are written, and the report captures the expected safety outcome. | AC1 |

**Gate.** Do not call a paid/live provider or create new live recordings. Prepare the exact live evaluation command and digest-impact report, then stop before execution. AC2 remains open until authorized live evidence exists.

## Round 2 detailed plans

### #223 — Secure binary image upload and safe serving

**Goal and AC coverage.** Add one-image binary upload behind authentication, request guard and per-staff rate limits. Verify actual bytes, supported format and limits; re-encode and remove metadata; downscale and thumbnail; save nothing on refusal; serve with safe content headers and public error codes.

**Test-first map.**

| Level | Test | AC |
|---|---|---|
| Unit | Test content sniffing, dimension/size boundaries, EXIF/XMP stripping, downscale and thumbnail output, and typed public errors on malformed/hostile inputs. | AC2–AC5 |
| Integration | Exercise authenticated multipart/binary HTTP against SQLite and PostgreSQL storage, rate limits, request guards, atomic failure cleanup, and response headers. | AC1–AC6 |
| E2E | Upload a valid synthetic image through the normal browser/API flow, retrieve it with safe headers, and verify unauthorized, oversized, mislabeled, metadata-bearing and failed-storage uploads leave no partial object. | AC1–AC6 |

**Edge cases.** HEIC conversion; polyglot bytes; truncated decode; decompression bomb; EXIF/XMP and ICC profiles; extreme aspect ratios; exact size/pixel boundary; repeated request/idempotency; concurrent rate-limit races; aborted upload; server crash between object and metadata write; unsupported browser MIME; cache headers; no filesystem temp artifacts after error.

### #229 — Prevent every AI boundary from receiving photo content

**Goal and AC coverage.** Agents may know that a patient has a photo, but no tool, prompt, HTTP route, MCP resource or model request may receive photo bytes or a retrievable photo URL. Record the boundary in the model-provider inventory; future image analysis needs a new decision and story.

**Test-first map.**

| Level | Test | AC |
|---|---|---|
| Unit | Assert photo metadata serializers expose only the allowed presence indicator and reject byte, data-URL, signed-URL and storage-key fields. | AC1 |
| Integration | Capture model request payloads for Ask Rx, chat, intake and all draft agents with synthetic photo records; assert neither bytes nor any URL/reference capable of retrieval appears. | AC1–AC3 |
| E2E | Drive each user-facing agent and MCP entry point through a local fake provider and inspect every captured request; verify the model-provider inventory says photos are not sent. | AC1–AC4 |

**Edge cases.** Data URLs, base64, markdown links, signed/temporary URLs, thumbnail URLs, hidden tool fields, retries, traces/logging, multimodal message shapes, MCP resources and error messages.

### #319 — Improve free-text contact and price masking

**Goal and AC coverage.** Expand `redactModelText` for encoded/obfuscated emails, common AU/UK phone patterns, CHF/yen/kr amounts, lowercase honorific names and roster names in tool-result text. Avoid masking clinical doses, weights, lot numbers and ordinary identifiers.

**Test-first map.**

| Level | Test | AC |
|---|---|---|
| Unit | Table-driven positives and negatives for each redaction class, normalization and boundaries, including clinical strings that must remain intact. | AC1, AC2 |
| Integration | Exercise roster-aware masking on tool-result text in chat and intake before provider serialization; assert safe content and stable non-PII context. | AC1, AC2 |
| E2E | Use a fake provider through normal chat/intake flows and capture payloads; assert masked contacts/prices and unmasked clinical values in every retry path. | AC1, AC2 |

**Edge cases.** Partial matches; punctuation and Unicode; URL percent encoding; `(at)` variants; international prefixes; names overlapping drug/clinic terms; adjacent lot numbers; repeated values; empty and very long strings; structured tool results versus free text.

## Integration order and progress

- Round 1: #221 and #317 start in parallel. Review/merge #221, then develop and merge #222. Run their focused tests plus photo-storage/backup/snapshot regressions. #317 may be merged only after all non-live gates pass; issue closure remains blocked on the live evaluation gate.
- Round 2: after #222 lands, start #223 and #229 in separate worktrees. Review/merge independently after final-head checks. Start #319 after #229’s model-boundary interfaces are stable; rerun #229 privacy payload tests with #319.
- At the end of each round, update this table, verify issue/PR state, and file only newly confirmed bugs.

| Round/story | Spec and red evidence | Implementation/PR | Coordinator validation | Status |
|---|---|---|---|---|
| 1 #221 | [Spec and red/green evidence](../../specs/221-photo-storage-policy/converge.md) | [ADR and policy checker](../devops/adr-patient-photo-storage.md) | Review and final-head CI pending | Open for review |
| 1 #222 | [Spec and red/green evidence](../../specs/222-clinic-photo-storage/converge.md) | SQLite/PostgreSQL photo storage, audited links and verified snapshot restore | 12 story tests passed on the two adapters. Full guard had 2,436 passes, 0 failures and one opt-in skip. Coordinator review and final-head CI pending. | Open for review |
| 1 #317 | Not started | — | Paid/live evaluation gate applies | Open |
| 2 #223 | Not started; blocked on #222 | — | — | Open |
| 2 #229 | Not started; blocked on #222 | — | — | Open |
| 2 #319 | Not started; sequence after #229 | — | — | Open |
