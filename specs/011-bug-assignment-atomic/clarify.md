# Clarify #24

- Q: Where does the authoritative decision run? A: inside `authority.write` (BEGIN IMMEDIATE). The patient precheck in
  `assignment.js` only preserves 404-before-unknown-vet error order and is re-evaluated in the transaction.
- Q: Roster validation inside the tx? A: No. Roster is reference data in a JSON file, not authority; the brief keeps
  roster/input schema behavior unchanged. A roster edit racing a request is out of scope.
- Q: Audit action names? A: unchanged `visit.create` / `visit.update` with `metadata.source: "ui"`, so history,
  change log, revert and projections keep working.
- Q: Idempotency fingerprint? A: `visit.assign` operation over {patientId, veterinarianId, assignedVeterinarian,
  reasonForVisit} + actor/initiator/reviewer + clinic. Replay returns the originally committed record.
- Q: Close racing assignment? A: both are write transactions; whichever commits first wins and the other re-reads.
  The assignment response is always the visit it committed.
- Q: How is RED forced deterministically across processes? A: a test-only scheduling seam: each child waits after
  the real open-visit read (old: wrapped `listVisits`; new: `hooks.assignmentRead` inside the tx) until its peer has
  also read or 1.5 s pass. The datastore, transaction and HTTP are never mocked.
- Parent constraints kept: OIDC/clinic binding guards untouched, synthetic data only, no outbound calls.
