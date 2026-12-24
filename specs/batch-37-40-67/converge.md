# Batch converge: #37, #40, #67

Local implementation/review gates passed 2026-12-24 on integration code aac4cc9 (includes main 87c31e0). [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124) is open and reviewable; pushed e1e58b4 exactly matched upstream and [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) passed audit/eval/test/docker. This final documentation commit is also gated on its exact-head CI before issue completion; final external evidence is recorded on the PR and issues.

## Constitution and AC reconciliation

| Item | New distinct tests | RED evidence | Independent GREEN | Acceptance |
| --- | --- | --- | --- | --- |
| #37 | 7 unit, 5 real SQLite/HTTP integration, 1 spawned-server E2E, 2 Chrome E2E | specs/037-newest-history/evidence/red-node.log and red-browser.log; worker RED e7c0e31 before implementation31f705f | focused13 + browser2; final full Node763/browser27 | AC1-5 locally converged: bounds, clinic/filter/order cursor, v1 asc compatibility, sparse pages, frozen snapshot/read exclusion, newest UI/toggle/races, ascending exports |
| #40 | 13 unit, 12 real-boundary integration, 6 normal-entry synthetic CLI E2E (31 total) | initial4a67565; reviewd22f3e4; sessionf21729e and corresponding red logs; maps in specs/040-eval-diagnostics/evidence/README.md | initial19, review9, session3; final full Node763 and replays | AC1-5 locally converged; bounded version1 traces with actual outcomes, recursive expected fields/redaction/absent distinctions, safe separate captures; review regressions fixed |
| #67 | 3 unit, 5 installed-library/store integration, 4 normal MCP/HTTP/npm entry E2E (12 total) | initial pre-fix graph3 failures across levels; drift probe; upstream range guardRED | final full Node763; fresh npm ci, Docker19 and audit gate | AC1-5 converged, PR body lists all 29 historically resolved advisory IDs; upstream independently merged same patches, final manifests equal main |

Exact test names and AC-to-test maps remain in per-item tasks/evidence. Existing coverage supplements 58 NEW tests (56 Node + 2 browser). No skipped tests were accepted as a pass.

## Codex independent commands

All paths below are under specs/batch-37-40-67/evidence. Node v24.20.0, npm12.1.0, Docker29.10.2, Chrome configured through QA_CHROME. Final lock SHA256 50cc34c1738d3ceccd10dc6d6a8e2dcb3ac5dbee057e88f8c7cfd4709febdd70; final package.json/package-lock.json byte-identical to main87c31e0.

| Command | Exit/result | Log |
| --- | --- | --- |
| npm ci (after upstream reconciliation) | 0 | upstream-final-ci.log |
| explicit all new Node test files | 56/56 pass | final-focused.log (before range reconciliation; latest full suite rechecks updated guard) |
| caffeinate -ims npm test | 0; 763 pass,0 fail/cancel/skip | final-node-system-awake.log |
| QA_CHROME Chrome caffeinate -i npm run test:browser | 0; 27/27 pass | final-browser-rerun.log |
| npm run test:eval -- --replay | 0; 36 cases, capture/safety100% | final-clinical.log |
| npm run test:eval -- --suite rx --replay | 0; 23 cases, all metrics100% | final-rx.log |
| caffeinate -i npm run test:docker | 0; 19/19 pass, includes actionlint; image602.9MB<650MB | final-docker-rerun.log |
| npm audit --omit=dev --json | 1; 2 moderate packages,1 underlying advisory;0 high/critical | upstream-final-audit.json |
| node scripts/audit-gate.js | 0; no applied exceptions | upstream-final-audit-gate.log |
| independent three review reproductions | false,false,directory_changed; no reference write | eval-review-probes-final.log |
| git diff --check | 0 | run during final inspection |

Two earlier full runs failed across shared macOS sleep intervals (including Dark Wake Thermal Emergency627seconds); original final-node.log, final-node-rerun.log, final-browser.log and final-docker.log retained. Power evidence is power-sleep-summary.log. The successful reruns use unchanged tests, timeouts and thresholds; a temporary system-sleep assertion released when npm exited. No permanent power setting changed.

Replay and scripted-provider tests are deterministic synthetic evidence, never live-model validation. No paid provider calls made; repository secret-name inspection returned no configured secrets.

## Review results and limitations

Codex independently reviewed history query/store/SQLite/UI and surrounding authorization/projection/export paths, eval report/scorer/worker/tool/workflow/capture/redaction/session code, and dependency graph/MCP/HTTP entry points. Detailed findings and Claude corrections: review.md. Blocking findings fixed RED-first: nested unexpected diagnostic values; secret-prefix truncation leak; capture-directory replacement redirect; unbounded bookkeeping/raw names/value accumulation; swallowed audit-start errors; loss of partial replies/real credential and network exposure in synthetic harness; ancestor developer instructions entering clinical context; intermediate-message concatenation into final reply.

Portable Node capture I/O uses inode/canonical-path rechecks and temp-source atomic link/rename, not descriptor-relative openat/linkat; arbitrary repeated hostile filesystem mutation is not guaranteed race-free. Pattern masking is conservative, not a universal PII detector. Rx effective instructions remain strict; its loader still probes ancestors before overriding them, outside this focused clinical change. npm12 blocks three install scripts identically before/after; Docker's own installation/runtime path passed.

Residual GHSA-rfgr-cjwv-66j6 (moderate) affects semver7.8.5 pinned exactly by pi1.11; no override/force/major change added. Still-open #68 tracks it. The 29 historically resolved advisory IDs are enumerated in specs/067-compatible-dependencies/evidence/advisories.md. Existing21-entry allowlist unchanged, zero applied. Prior Docker @types defect does not reproduce; current-main Dockerfile already strips declaration-only packages and all packaging/runtime assertions remain intact.

Main advanced through another actor's Dependabot122/123 merges; inspected then merged87c31e0 normally at9abbf3e, with Claude guard adaptationaac4cc9. This batch did not merge those PRs or modify their branches. #67 now adds tests/evidence against the already-patched graph rather than a net production lock change. #70 remains closed and untouched; #97 remains externally source-verification blocked, no FDA data invented.

## Orca Claude dispatches

- #37 initial ctx_d9cf95153ed0, worker commits e7c0e31/31f705f, integrated ed912f2/03cf54b.
- #40 initial ctx_204c98e5ba3d, worker4a67565/47f34ac, integrated8bfc98e/aa1fff0; review ctx_740bbc589fa7 workerd22f3e4/14403b1 integrated766f204/5da710a; final ctx_2a0dcc4825a8 workerf21729e/6fa8c61 integratedc6818e3/708845c.
- #67 initial ctx_d07826e930f8 worker5a69f44 integrated3b5f0f9; offline-runtime followup ctx_63ed6133bd6c workerf4b3455 integrateda51f281; upstream guard ctx_283b165183e7 workercfde8b0 integratedaac4cc9.

All Claude tasks settled successfully. No helper agents or additional coordinator. Original dirty checkout untouched; no merge/deploy or force push authorized/performed.


## Publication verification

Final-head CI on documentation commit 4a24a04 (run 51582894747) exposed two existing scheduling-sensitive MCP tests: a 100 ms approval expired before pending assertions, and a 300 ms heartbeat lease expired while child processes started under load. Audit/eval/Docker passed, but that head's Node gate was not accepted. Claude reproduced both RED with controlled request delay/process stall, then changed only fixtures (65a5eec): controlled Date/setTimeout with explicit TTL-1/TTL approval assertions, and a 1500 ms test lease with persisted deadline/renewal observation and unchanged crash recovery/fencing checks. Production defaults, code and safety assertions are unchanged; an over-lease control still fails closed. New exact-head CI remains mandatory. Independent focused timing tests pass 34/34; final full Node rerun is recorded in timing-independent-full.log. Failed CI and worker RED/GREEN/control evidence are retained.

Branch: jbaker7989/vetscribe-37-40-67. PR: https://github.com/jbaker7989/VetManagementService/pull/124. Verified push e1e58b4045c60bafe00223b07aeb22f3c5641c56 == remote head == CI head; CI run https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698, conclusion success. Structured evidence: evidence/publication-ci-e1e58b4.json and publication-checks-e1e58b4.json. Optional live clinical/Rx steps skipped because no provider secret configured; no live-model validation claimed. Required audit/eval/test/docker jobs all passed; Greptile Security is neutral, not a blocking failure. Final documentation-head CI and issue completion results are linked externally on PR #124 and issues #37/#40/#67 to avoid a self-referential commit SHA.
