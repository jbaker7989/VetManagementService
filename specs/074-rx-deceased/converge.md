# Converge: #74 Ask Rx refuses deceased patients

**Branch:** `r11/74-rx-deceased` (from `origin/main` 16d0db9). No push, PR or GitHub changes.

## Acceptance criteria → tests

| AC | What | Tests |
|----|------|-------|
| AC1 | Route: 409 `{ error: "This patient is recorded as deceased", code: "PATIENT_DECEASED" }`, no-store, before any A2A row, model call or workflow run. Audited as `rx_consultation`/`denied`, `{ source: "ui", reason: "patient_deceased", status: 409 }`, value-free. | integration "an inactive patient gets 409 before any A2A row, model call or workflow run…"; unit "both closed audit vocabularies keep reason patient_deceased"; e2e "#74 end-to-end…" |
| AC2 | Rx agent's own check (defence in depth), including a death recorded between the route's check and the agent's lookup | unit "the Rx agent refuses an inactive patient before any A2A row or model session"; integration "defence in depth — a death recorded between…" |
| AC3 | No Ask Rx button for an inactive patient; `/api/patients` carries `isActive` and still no contact fields; a stale page shows the 409 text | unit (UI) "no Ask Rx for an inactive patient…"; integration "the staff patient list carries isActive…"; **browser** `test/browser/rx-deceased.browser.test.js` (2 tests); e2e (list `isActive` before and after the death) |
| AC4 | Revived patient (`isActive: true` again) gets 200 and can be prescribed for | unit "a revived patient reaches the Rx session"; integration "a patient revived after death gets 200" and the store scenario (revival restores prescribing, both adapters); e2e (revival → 200) |
| AC5 | Store: no NEW prescription for a deceased patient, on every write path, both adapters; recorded entries, other visit changes, revert and restore are unaffected | integration (sqlite + postgres): "no new prescription for a deceased patient; history and other visit changes are unchanged…", "revert and snapshot restore … are not blocked", "the approval gate and the chat tool refuse…"; integration "an Ask Rx prescription proposal and an MCP proposal … are refused before queueing"; unit "the store's refusal is a public, value-free prescription error"; e2e (a prescription queued while alive can't be approved after the death; a new one is refused) |
| AC6 | Issue tests: active 200 / inactive 409 with no A2A rows and no model call (the stub counts calls) / revived 200 / browser test with no button | as above |

The constitution's three levels: **unit** `test/rx-deceased-unit.test.js` (6 tests), **integration**
`test/rx-deceased-integration.test.js` (6 route tests, plus 3 store scenarios × 2 adapters), **end-to-end**
`test/rx-deceased-e2e.test.js` (1), and **browser** `test/browser/rx-deceased.browser.test.js` (2).

## Gap found while building (recorded for the issue)
The plan said "a prescription approval for a deceased patient is already governed by the store". **It wasn't.** On
`main` 16d0db9, `store.prescriptionProblem` returned `null`, and an approved `upsert_visit` with new medications was
saved on a visit whose patient had `isActive: false`. I checked this with a scratch test, since deleted; it's also
reproduced by the red integration scenario and by the red e2e test.

The coordinator chose to fix it here (option a):
- `lib/store.js` `applyVisit` (called by `commitChangeIn` inside the write transaction) throws a value-free
  `PrescriptionRecordError` "This patient is recorded as deceased" when new medication entries are added for an inactive
  patient. `prescriptionProblem` returns the same text. The edit stays out of `commitChangeIn`'s body, which #88 also
  edits this round.
- The rule looks only at new entries. Recorded medications and protected history are unchanged. Revert and restore
  write records directly and never call `applyVisit`, and a test shows both still work for a deceased patient's visit.
- Paths covered: the approval gate (save-time refusal of a proposal queued before the death), chat (`upsert_visit`
  tool preflight), MCP proposals (`/api/integrations/proposals` preflight), Ask Rx prescription proposals
  (`/rx-proposals` preflight). Structured upload writes patients only (`patientFields` has no medications), so it
  can't add a prescription.
- Not covered by design: moving a visit that already holds prescriptions onto a deceased patient (`{ id, patientId }`
  only) adds no new entry, so this rule doesn't apply.

## Files outside the item's list (each approved by the coordinator)
- `lib/auditEvents.js` (`METADATA_REASONS`) and `lib/httpAudit.js` (`METADATA.reason`): `+ "patient_deceased"`.
  `ROUTE_INVENTORY` is unchanged, because `rx_consultation` is already a listed denial for the route.
- `server.js` `GET /patients` projection: `isActive: p.isActive !== false`. `summarizePatient` is unchanged, so model
  views and evals are unchanged.
- `lib/store.js`: the prescription rule above.
- `test/approval-security.test.js:365` and `test/smoke.test.js:11`: the exact `/api/patients` row gains
  `isActive: true`. Both still deep-equal the whole row, so no contact field can leak.
- `test/backups.test.js` ("CLI can rehearse recovery from an approved malicious-looking mutation"): the two seeded
  incident writes are swapped (the injected prescription first, then `isActive: false`), with one comment line. The
  rehearsal and every assertion are unchanged. The old order is now refused by the store, which is the intended #74
  behaviour.

New file: `lib/patientStatus.js` (the rule, the fixed text and the error).

## Results

| Command | Result |
|---------|--------|
| RED, before implementation (`evidence/red.log`, SQLite) | 19 tests: 5 pass (guards and constants), **13 fail** (the defect tests), 1 skipped (PostgreSQL not set for the red run) |
| New and adjusted tests, SQLite + PostgreSQL 16 (`evidence/green-new-tests.log`) | 40 tests, 40 pass, 0 fail |
| `npm test --test-concurrency=2` with PostgreSQL 16, container `vet-pg-r11-74` (`evidence/green-npm-test-pg.log`) | 1467 tests: 1465 pass, 2 fail, both timing tests that pass or fail the same way on `main` (below) |
| `npm run test:eval -- --replay` | PASS: capture 100%, safety 100%, 36 cases |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, every count at threshold |
| `npm run test:browser` (`QA_CHROME` = headless Chrome, `evidence/green-browser.log`) | 55 tests, 55 pass (serial). An earlier run alongside `npm test` had 5 Chrome process timeouts (about 22 s, the harness's own timeout), all passing when rerun. |
| `npm run test:docker` | Not required for #74 (the plan names it for #214 and #208) |

**Timing-sensitive failures and reruns** (round 11 rule 10: report both runs):
- First full run: `test/cycle2-lease.test.js` (C2L "expired lease") and `test/eval-replay.test.js` (CLI e2e, killed at
  its timeout) failed under load. Both files passed when rerun alone (10 of 10 tests). The same first run surfaced the two pinned
  tests above, which were then updated.
- Second full run: `test/cycle2-lease.test.js` (C2L "SIGKILL after the claim") passed alone 6/6, twice.
  `test/durable-state-integration.test.js` "two processes cannot both settle one proposal" is the known 50 ms timer
  flake (N11). Running that subtest alone 10 times failed 4/10 on this branch and **6/10 on `origin/main` 16d0db9**, so
  it's not caused by this change. It isn't touched here.
