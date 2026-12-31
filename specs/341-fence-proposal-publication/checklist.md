# speckit.checklist

Inputs were the live issue, spec, clarification and plan. Observable checks for the publication and recovery contract:

- CHK1 (AC1, AC3, AC4): missing, changed, or expired claim and mismatched run/visit/trigger cannot insert. Live matching claim can publish.
- CHK2 (AC2, AC3, AC5): every staged mutation checks inside its writer. Cancellation, audit and link cannot land after takeover. The winning draft and creation event share the job's original or replacement run. Only one attempt succeeds.
- CHK3 (AC1, AC2, AC5): simulate a serialization retry on PostgreSQL and contention on SQLite. No duplicate row, event, or runtime callback on retry.
- CHK4 (AC2, AC5, AC7): recover from an insert-only draft, an event without marker, an audit outage, and success without a job link. Repair evidence without a model call. An attempt's audit is idempotent by job and attempt and prior evidence is preserved.
- CHK5 (AC6, AC7): normal authenticated staff entry shows one draft and consistent runs. Review, switch, Re-run and turn lease regressions pass.
