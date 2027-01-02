# #299 Preserve anomaly windows across tool kinds

[Issue #299](https://github.com/jbaker7989/VetManagementService/issues/299) · Round 28, item 1

An operator who sets the tracker cap to its minimum should still see alerts for a single session that interleaves reads and mutation proposals. When a kind runs out of space, reclaim expired windows first, then use alert recency to choose a live victim.

On `993d9ed`, 30 alternating `find_patient` and `upsert_visit` calls from one synthetic session produced zero alerts at cap 1 and 35 at cap 10,000. See `evidence/reproduction.log`.

## Acceptance criteria

- **AC1.** The minimum cap is at least 2 keys per kind, or the cap applies per kind.
- **AC2.** A cap eviction prefers expired windows, or the windows that least recently raised an alert. (The key just touched is already never evicted.)
- **AC3.** Unit, integration and e2e coverage.
