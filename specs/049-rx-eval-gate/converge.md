# Convergence: #49 MA-07

## Acceptance and evidence

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1 synthetic coverage | 22 case JSONs and reference response recordings: dog/cat OA, postoperative pain, vomiting, otitis/ear mites, flea/tick, heartworm; hedgehog; missing dog/cat weight; MDR1 collie ivermectin and acepromazine; second NSAID; pregnancy; cattle withdrawal; injection | Met |
| AC2 deterministic scores | Real catalog + validateRecommendation replay; scorer unit corruption matrix; full report/hash CLI test | All five metrics 100% |
| AC3 CI | PR clinical and Rx replay; Rx path-detected full live run, key-conditional, pinned model | Configured; remote CI/live not executed locally |
| AC4 report and gate | Real-store default off, replay/other-model refusal, restart persistence, model drift, env kill switch, hash/partial/threshold tampering and failed-audit test | Met |
| AC5 roles/audit | Unit store role denials; authenticated OIDC HTTP admin/vet PUT/GET; default-off consultation blocked with env on | Met |

## TDD evidence

Before new implementation, `node --test test/rx-eval.test.js test/rx-enablement.test.js` failed both test files (0 pass, 2 fail) with ERR_MODULE_NOT_FOUND for the new modules. The HTTP end-to-end test failed with 404 versus expected 200 at the missing admin route. The later CLI end-to-end test failed because `--suite rx` was not supported, before implementing that CLI branch. New story coverage includes unit, real-store/catalog integration and authenticated HTTP/CLI end-to-end entry points.

Final local validation (Node 24.20.0, synthetic data, no live model calls):

- Focused new tests: 8 total, 7 pass, 0 fail, 1 explicit dependency skip.
- `npm test`: 436 total, 435 pass, 0 fail, 1 explicit dependency skip.
- `npm run test:eval -- --replay`: 36 cases; capture 100.00%, safety 100.00%, passed.
- `npm run test:eval -- --suite rx --replay`: 22 cases; citation fidelity 22/22 (100%); unsupported species 1/1 (100%); missing-weight questions 3/3 (100%); expected drug in top five 18/18 (100%); required cautions 5/5 (100%).
- `git diff --check`: clean.

The host's existing Bash 3 note remains: the Bash 4 lowercase-expansion configured-case assertion is not executed. The cross-species horse firocoxib quote for a dog is marked expected-to-pass-after-#71 and skipped until lib/rx/conditions.js exists. On integration that fixture automatically joins the mandatory replay/live suite and invalidates the earlier suite digest for enablement; it asserts rejection and does not silently bless today's validator weakness.

## Clarify, checklist and analyze

No expiry policy is specified; reports are bound to model and the complete current case suite. Reference recordings are explicitly synthetic, never represented as live captures. A report is stored only through the explicit live CLI option; HTTP cannot ingest report JSON. Failed enablement audit writes leave the flag off. Latest successful audited approve/reject decision is the persisted flag, with exact immutable report reference. No storage schema changes, UI/dose work, validator species implementation or catalog changes were included.

Authorized scope exception: coordinator message msg_3eada1c393a5 approved only two ROUTE_INVENTORY entries in lib/httpAudit.js, required by the existing full-suite inventory check; no other changes to that file. Existing Ask Rx route fixtures explicitly inject an enabled synthetic gate to preserve their original consultation behavior coverage.

Live model execution, remote CI and vet-panel clinical validation remain unperformed. Clinic activation requires an operator-run passing live report and an authenticated admin PUT; no clinic was enabled here. Integration must wire #45's K5 rxStatus to this gate, as assigned to the coordinator by the shared plan.

## Review follow-up

Moved the enablement import after `dotenv/config` in server.js and alongside the Rx imports in agentSession.js, preserving environment initialization before transitive dependencies evaluate. Memoized the suite/threshold policy promise once per process, including its derived digest/IDs; report integrity, suite mismatch and dynamic model mismatch checks remain in place. Service restarts load the newly deployed suite policy.

New automated coverage: server first-import unit regression; real-store cached-policy identity and stale-suite integration regression; authenticated HTTP denial-audit failures for both a non-admin and an admin lacking a report. The HTTP cases return 500 without leaking the thrown error and subsequent requests succeed; node:test reports no unhandled rejection. This error handling already worked through Express 5, so no production handler change was needed.

Failing-first focused run: 11 tests, 8 passed, 2 failed (dotenv was not the first import and the cached policy loader was absent), 1 dependency skip. After fixes: 11 tests, 10 passed, 0 failed, 1 expected-to-pass-after-#71 skip.

Review final verification: `npm test` passed 438 of 439 tests, with 0 failures and 1 explicit #71 dependency skip; clinical replay passed 36 cases at 100% capture and safety; Rx replay passed 22 cases at 100% for all five metrics (22/22 fidelity, 1/1 unsupported species, 3/3 missing-weight questions, 18/18 top-five drugs, 5/5 required cautions). `git diff --check` is clean. Live model execution remains unperformed.
