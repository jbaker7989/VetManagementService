# Plan #24

1. Read constitution, cycle3 plan (24-A/B/C, lane ownership lines 31/33/54-56/63) and reviewed cycle2 store
   (`mutate`, `leaseTransaction`, fencing, request rows). Done.
2. Tests FIRST in `test/bug24-assignment-atomic.test.js` + child helper `test/helpers/assignment-race-child.js`;
   capture RED against the unchanged tree (`three-cycle-evidence/cycle3-bug24-red.log`).
3. Add `lib/assignmentDecision.js` (pure `findOpenVisit`, `decideAssignment`).
4. Add `store.assignOpenVisit`: idempotency read (fast replay), `before-change` snapshot, then ONE `authority.write`:
   re-check request row (replay or 409), lease fence, `getRecord("patients")` (404), `listRecords("visits")`, the
   test-only `hooks.assignmentRead` scheduling seam, `decideAssignment` (400), then the shared visit commit helper
   (record + revision + event + request row). Projection after commit as for every mutation.
   The existing mutate body is extracted to `commitChangeIn(t, ...)` unchanged in behavior so both paths write
   identical evidence. No authority-port change is needed: `write` already gives a serializable cross-process tx.
5. `lib/assignment.js`: drop the module promise queue and the `listVisits` read; keep schema parse, patient 404
   precheck (error precedence only, re-checked in the tx), roster 400; call `assignOpenVisit`; return the record.
6. GREEN focused + full `npm test`; update tasks/analysis/converge with commands, counts and limits.

Rollback: revert the commit; no schema or data migration (events/records use existing tables and actions).
