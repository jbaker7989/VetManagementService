# Codex independent review

Integration baseline: 0a342a7, plan 6505c0d. Review complete; local gates and publication CI on e1e58b4 pass. Final documentation-head verification is recorded on PR #124 before issue completion.

## #37

Reviewed lib/auditHistory.js query parsing, cursor encode/decode/fingerprint, both scanners, projection/permission checks and history/export handlers; lib/store.js public and transaction audit queries; SQLite authority range queries; public history helpers and app request/export state; corresponding normal HTTP and browser tests.

- Descending reads use inclusive safe upper bounds and decrease position to sequence - 1. Sparse rows and page/scan-budget cutoffs retain actual progress, including empty pages. Frozen watermark precedes own read event; concurrent append cannot enter later pages. SQLite query uses the existing sequence index.
- Clinic is authenticated independently of cursor contents; matchesFilters still excludes other clinic events. New cursor direction/filter binding and legacy asc-only treatment preserve the existing validation authority model. Cursors remain unsigned position data granting no new authorization, as documented.
- Request gate checks identity after fetch and JSON parse, and in catch/finally. New search/order/close invalidates old requests. Export uses separate generation check. Escaping, record links, role gates and export ascending semantics remain intact.
- No blocking production defect found. Corrected documentation inconsistencies for cursor v2 and descending audit offsets; added order semantics to shared README route table.
- Independent focused 13 Node / 2 browser tests pass. Full integrated regressions pending final reconciliation.

## #67

Reviewed all 17 lock node updates and package ranges, installed-resolution graph checks, fresh npm ci, spawned MCP raw JSON-RPC/HTTP tests and cleanup bounds. Lock updates remain within current declared ranges, including pi 1.10 -> 1.11 minor; no major rollback or stale prior lock import. Historical prior df68396 packaging failure does not reproduce on current main or patched dependencies: independent Docker 19/19 passes, including runtime, non-root, declarations exclusion, size budget and actionlint.

- Review gap: worker initially called the allowlist empty. It still has 21 unchanged historical entries; the patched gate applies zero. Claude followup f4b3455 corrects the evidence.
- Review gap: original integration built tool schemas without constructing pi. Claude followup f4b3455 adds an installed real-pi session regression with offline faux model stream, real tool callback and result, temporary HOME, in-memory credentials, disabled network refresh and network/home-read sentinels. It passes baseline 1.10 and patched 1.11; no production fix was needed. This is synthetic compatibility evidence, not live-model validation.
- Independent original 11 focused tests pass; full suite includes the additional session test. Independent postpatch audit exits 1 for one moderate advisory GHSA-rfgr-cjwv-66j6 (semver 7.8.5 pinned by pi) reported as two vulnerable packages including parent; no high/critical. Existing gate passes without exception expansion. The 29 resolved IDs are listed in specs/067-compatible-dependencies/evidence/advisories.md.
- No override added. Residual followup belongs to still-open #68; #68/#69 major-upgrade scope remains untouched by this batch.

## #40

Initial implementation aa1fff0 integrated. Independently ran the original 19 focused tests: pass. Review of diagnostics/redact/capture/runner/worker/scorer/format/rx/CLI/synthetic and surrounding real tools/workflow found blockers the original tests miss:

1. Top-level expected parameter keys allow unexpected nested values (medications[].unrelatedNested) to persist. Recursive expected-field selection is required.
2. cleanText truncates before masking known secrets. A long known environment secret containing whitespace persists a prefix when the first bounded slice no longer contains the complete secret.
3. Prepared capture directory identity is not checked on writes. Renaming it and replacing its path with a symlink to eval/recordings permits a reference write without overwrite. Atomic final file creation alone does not protect ancestor traversal.

Codex synthetic reproducer: /tmp/vetscribe-review-probes.mjs; results evidence/eval-review-probes-red.log (all three leak/safety predicates true). No clinic data or actual secrets used. Claude followup ctx_740bbc589fa7 added nine RED-first regressions and fixes (766f204/5da710a); independent original probes now report false/false/directory_changed with no reference write, and 28 focused tests pass. Also fixed bounded missing-end bookkeeping/raw names/tree accumulation, bounded streamed text plus partial failure reply, truthful toolStart failure outcomes and isolated credential-free synthetic runtime.

Further review found ancestor development AGENTS/CLAUDE files entered clinical prompts and intermediate assistant text was concatenated into the reported final reply. Claude followup ctx_2a0dcc4825a8 added three RED-first regressions then fixed both (c6818e3/708845c). Independently inspected noContextFiles plus exact trusted instructions and message boundary handling; focused final run passes all 56 new Node tests. Synthetic CLI verifies zero network, credential-env and unintended home/context reads with armed traps. Rx already replaces its effective instructions; ancestor probes remain outside its effective prompt and are documented as a limitation, with no unrelated Rx production change.

Capture writes use pinned device/inode/canonical path and rechecks around exclusive temp creation and atomic link/rename publication. Unit and real filesystem tests cover traversal, symlinks, collisions, interrupted writes, and single swaps at several operations. This is portable fail-closed validation, not descriptor-relative openat/linkat I/O; do not claim an adversarial arbitrary repeated-swap guarantee. Redaction remains conservative pattern masking plus known-secret and structural policies, not universal PII detection. Diagnostics add completed/incomplete outcomes for reads/missing callbacks rather than falsely calling those approved.

## Upstream and environment reconciliation

While validation ran, another actor merged Dependabot #122/#123. Current main 87c31e0 has the identical resolved graph and package versions plus raised root ranges (pi ^1.11.0, MCP SDK ^1.32.3). Inspected then merged main normally at 9abbf3e; no Dependabot branches modified or merges performed by this batch. Claude guard followup aac4cc9 updates range assertions RED-first against the new main. Final package.json and package-lock.json equal current main exactly; #67 now contributes 12 new tests/evidence, not a net dependency patch. Prior before/after audit evidence remains valid historically.

Two full local runs crossed macOS system-sleep intervals. Failed logs are retained, not counted green. Power log confirms a Dark Wake Thermal Emergency sleep lasting 627 seconds during a failed Node rerun. Browser and Docker reruns pass 27/27 and 19/19. Node rerun with a temporary system-sleep assertion passes 763/763 in 42.6 seconds; no timeout, safety threshold or test check was weakened. Local review and convergence are complete; remote publication and exact-head CI remain gated separately.
