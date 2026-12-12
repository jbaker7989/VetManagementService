# Converge #23

Status: Claude implementation complete and focused/full checks green in the lane worktree (base 6abdea3, Node v24.20.0, npm 12.1.0, Docker 29.10.1).
Codex independent integration/full-suite evidence and subsequent independent Claude review are still required before final cycle publication.

## Change
`lib/storedRecords.js`: `validateStoredCollection` rejects a repeated `id` within the collection it validates
(`Invalid <collection> collection: duplicate record identifier`, no stored values). Signature, return value and all prior rejections unchanged.

## Expected RED (before the change) — `three-cycle-evidence/cycle1-bug23-red.log`
`node --test test/duplicate-identifiers.test.js` → tests 5, pass 0, fail 5, skipped 0, exit 1.
- unit: `Missing expected exception` on the issue's exact reproduction (duplicate `p-0001` accepted).
- integration `duplicate patients` / `duplicate visits`: `Missing expected rejection` from real `checkReady`.
- e2e: `/readyz must fail closed on duplicate IDs` (spawned `node server.js` answered 200).

## GREEN (after the change) — `three-cycle-evidence/cycle1-bug23-green.log`
| Command | Result |
|---|---|
| `node --test test/duplicate-identifiers.test.js test/stored-records.test.js test/health.test.js` | 13 pass, 0 fail, 0 skipped |
| `npm test` | 144 pass, 0 fail, 0 skipped (baseline 139 + 5 new: 3 tests, 2 integration subtests) |
| `npm run test:docker` | 18 pass, 0 fail, 0 skipped |

## AC → test
| AC | Test (test/duplicate-identifiers.test.js) | Result |
|---|---|---|
| AC1 | `#23 unit: validator rejects duplicate patient and visit IDs, keeps unique legacy and cross-collection IDs` | pass |
| AC2 | `#23 integration: real file-backed checkReady rejects duplicates without changing data, then recovers` | pass (both subtests) |
| AC3 | `#23 e2e: node server.js reports /readyz and /health 503 on duplicate IDs, /livez 200, repaired data ready` | pass |

No mocks, stubs or skips: real files, real `createStore`, real spawned server process and HTTP. Synthetic data only. Logs have local paths replaced by `<repo>` and contain no secrets.

## Limitations
- `upsertPatient`/`upsertVisit`/`findPatient` in `lib/store.js` (#15-owned) still do not validate on each call; protection comes from readiness failing closed. #15's canonical legacy import must call `validateStoredCollection` so duplicates never become authority.
- E2E runs local anonymous mode (no `VET_CLINIC_ID`/OIDC); clinic-bound readiness is covered by existing tests and is unchanged.
- `test:browser` not run: the change has no UI surface.
