# Implementation plan

Follow the constitution with failing-first unit, real SQLite/HTTP integration, and browser end-to-end tests. Change applyPatient to timestamp explicitly supplied weights. Add a store confirmation method that reads and compares under the authority write lock and uses commitChangeIn with an explicit audit action; preserve request idempotency and await all transaction operations. Expose a staff-only route returning only the confirmed weight and server date. Add the route inventory and configured maximum age to rx-context. Add a form-only helper/button and approval-card-only note helper.

## Checklist / analyze

- Keep same-value weight in buildDiff with a re-confirmation note; suppress every other unchanged field as before.
- Positive finite numeric weights only; strict confirmation input rejects extra fields, nulls and coercion.
- Audit/revision failures roll back the confirmation; retry fingerprints distinguish confirmations from ordinary saves.
- Browser uses the stored weight, not an edited form value, and keeps context/date synchronized after confirmation.
- No prompt, environment variable, agent wiring, tablet rendering or storage projection changes.
- Required suites: npm test, clinical replay, Rx replay, browser and archive.
