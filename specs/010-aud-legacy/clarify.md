# Clarify #21

Minimal metadata/provenance classification approved by parent; implementation follows the completed cycle2 gate (be1e3b3). Retention proposals remain unapproved. OIDC/local-cloud portability and bound-volume identity cannot regress.

Decisions taken by the worker within the approved minimal classification (each is conservative and reversible):

| # | Question | Decision | Why |
|---|---|---|---|
| Q1 | What are "available audit exports"? | (a) pre-#15 stdout activity logs (`event: api_activity / system_activity / tool_call`) supplied with `--activity-export`; (b) versioned NDJSON from `restore export-events` or `/api/audit/export` JSON events supplied the same way. Versioned rows already in the authority count as `already_captured`; versioned rows not in it are rejected `foreign_versioned_event`. | No other export format existed. Foreign versioned events cannot be verified as this clinic's evidence. |
| Q2 | When is a legacy actor "verified"? | Only for canonical legacy revisions or retained copies whose SHA-256 matches the cutover provenance. Everything else is `unverified` and stored as the unknown actor. | Plain JSONL is editable; only the cutover hash is evidence. |
| Q3 | Original timestamps vs ordering | `timestamp` = original time; `sequence` = import order; `provenance.importedAt` = now. | Keeps time filters truthful; sequence stays monotonic append. |
| Q4 | Same original change ID, different payload | Reject `id_collision`, keep first accepted. | "Used safely with payload collision check". |
| Q5 | Identical activity rows | Identity includes occurrence index within the source; occurrences > 0 add uncertainty `ambiguous_identical_rows`. | Overlapping exports dedupe; genuine repeats are not collapsed; ambiguity reported, not resolved. |
| Q6 | Malformed change log at first cutover | Unchanged: cutover fails closed (#15). Operator moves the file aside, cuts over, then supplies it with `--change-log`, where bad rows are counted with gaps. | Avoids weakening a reviewed fail-closed rule; still gives malformed history a counted path. |
| Q7 | R-3 non-token IDs | Fail cutover and readiness with value-free guidance; `check-ids` reports counts/positions. No mapping. | Mapping needs approval that does not exist. |
| Q8 | Over-cap source | Refuse the whole run (exit 2) before any write. | Partial import would silently lose rows. |
| Q9 | Post-cutover rows in legacy sources without an event ID | Reject `after_cutoff`. | Comprehensive capture covers that period; we cannot match them. |
| Q10 | Volume not bound to a clinic | Refuse apply (`CLINIC_UNBOUND`); `--clinic-id` must equal the binding. | History is tenant-scoped; unbound imports would be unbound legacy. |
