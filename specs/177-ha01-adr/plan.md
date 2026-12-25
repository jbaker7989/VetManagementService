# Plan: HA-01 ADR (#177)

## Approach
A documentation story, tested like code. One test file, `test/docs-ha-adr.test.js`, with small Markdown helpers
(headings and section bodies, the first pipe table in a section, inline links, GitHub heading slugs, link resolution
inside the repository) and assertions on the three documents.

## Files
| File | Change |
|---|---|
| `docs/devops/adr-ha-01-consistency-and-availability.md` | New ADR |
| `docs/devops/production-runbook.md` | The "Single replica" constraint only, replaced by "Replicas and availability" |
| `docs/product/02-planning-and-alignment/gap-analysis-2026-12-25.md` | The HA-01 row and the backlog-hygiene list |
| `test/docs-ha-adr.test.js` | New test |
| `specs/177-ha01-adr/*` | This folder |

No code, route, env var, storage operation or `agent-home` change.

## Test levels (constitution III)
- **Unit:** the Markdown helpers on a fixture string; each ADR section on its own (status, CAP decision, dependency
  table, targets, story mapping).
- **Integration:** the ADR across documents: the runbook's Constraints section links it and keeps the SQLite warning;
  the gap analysis row links it and the hygiene list is corrected.
- **End-to-end:** a reader's path: start at the runbook, follow its link to the ADR, resolve every relative link and
  anchor in the ADR, and check the HA issue numbers agree with the gap analysis.

## Risks
- Wording tests can be brittle. Patterns check the decision's substance (numbers, named stories, required phrases from
  the plan) rather than whole sentences, except the gap-analysis consistency wording, which the plan says to reuse.
