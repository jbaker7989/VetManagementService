# #24 Atomic multiprocess check-in assignment

Issue: https://github.com/jbaker7989/VetManagementService/issues/24
Normative plan: docs/product/02-planning-and-alignment/cycle-3-audit-development-plan.md (24-A/B/C). Read the constitution first.

## Defect (reproduced)
`lib/assignment.js` read `dataStore.listVisits()` in one authority read, decided in JavaScript, then wrote with a
separate `upsertVisit` transaction. Its only protection was a module-level promise queue, which serializes one
process. Two Node processes on one SQLite volume, both reading an empty visit list, each created a visit
(`v-0001`, `v-0002`): two open visits for one patient. Evidence:
`docs/product/02-planning-and-alignment/three-cycle-evidence/cycle2-assignment-race-reproduction.log` and the new RED
log `three-cycle-evidence/cycle3-bug24-red.log`.

## Acceptance criteria
- AC1 (24-A): the open-visit read, select, create-or-update, revision, audit event and request row run in ONE authority
  write transaction (SQLite `BEGIN IMMEDIATE`) that is the only decision authority. Simultaneous check-ins from separate
  processes cannot create two open visits for one patient. No in-process JS queue is relied on.
- AC2 (24-B): every committed assignment has a `visit.create`/`visit.update` event with the trusted actor, clinic and
  request ID, written atomically with the change. Same request ID + same operation/principal replays the stored
  result without a second event; a changed operation or principal with that request ID is `409 REQUEST_CONFLICT`.
  An audit/storage failure rolls back the whole assignment; a retry then commits exactly once. Existing behavior is
  preserved: latest non-closed visit is updated, `veterinarianId: null` clears it, clear with no open visit is 400,
  a new check-in needs a non-blank `reasonForVisit` (400), unknown vet 400, missing patient 404, schema errors 400.
  Different legitimate concurrent requests may update the same single open visit, each with its own event. A
  close racing an assignment is linearized: the response is the committed visit, and the stored state matches it.
- AC3 (24-C): concurrent normal HTTP assignments to two spawned `node server.js` processes sharing one volume leave
  one open visit per patient, consistent responses (one create, the rest update the same visit), and durable
  events that are still present after both processes stop and a fresh process reopens the authority.

## Decision rule (pure helper `lib/assignmentDecision.js` `decideAssignment`)
| Visits for patient (oldest first) | veterinarianId | reasonForVisit | Decision |
|---|---|---|---|
| has a non-closed visit | any (incl. null) | ignored | update the LATEST non-closed visit's `assignedVeterinarian` |
| none non-closed | null | any | reject 400 `No open visit to clear the veterinarian from` |
| none non-closed | vet | blank/absent | reject 400 `reasonForVisit is required to check in a pet with no open visit` |
| none non-closed | vet | non-blank | create a checked-in visit with reason and vet name |

Rejection is returned as data (`{ kind: "reject", status, message }`); the helper does no I/O.

## Interface
`store.assignOpenVisit({ patientId, veterinarianId, assignedVeterinarian, reasonForVisit }, context)` returns
`{ record, event, replayed }`. `context` is trusted server context (source, actor, requestId, lease) exactly as for
`mutateVisit`. The roster lookup (vet id -> name) stays in `lib/assignment.js` before the transaction (the roster is
reference data outside the authority). `assignVeterinarian(args)` keeps its signature and resolves to the visit record.

## Out of scope / non-goals
No `server.js`, `auditEvents.js`, `storedRecords.js`, legacy import, history, package or archive changes. HTTP request
IDs are generated per request by the server, so a browser retry is a new request; request-ID replay is verified at the
store boundary.
