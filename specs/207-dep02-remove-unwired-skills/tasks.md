# Tasks: DEP-02 (#207)

## Failing tests first
- [x] T1 Unit, `test/dep02-unwired-skills.test.js`: shipped skill and capability inventory (AC1, AC2).
- [x] T2 Integration, same file: real session resources and tool inventories with fake providers; outbox boundary (AC1, AC2).
- [x] T3 End-to-end, same file: eval CLI with scripted owner-delivery tool calls, scored at the committed thresholds (AC2, AC3). The full replay is separate AC3 evidence.
- [x] T4 Run T1–T3 before the change and record intended failures → `evidence/red.log`.

## Implementation
- [x] T5 Delete `agent-home/skills/send-email` and `agent-home/skills/web-fetch`.
- [x] T6 `lib/agentSession.js` comment; `lib/deliveryOutbox.js` reasons; README line.
- [x] T7 `deprecations.md` row 2 Removed in round 12, and its section.

## Verification
- [x] T8 Targeted green, then full `npm test` (SQLite and PostgreSQL), clinical and Rx replays, Docker context and
  `test:docker`, audit gate, `git diff --check` → `evidence/green.log`.
- [x] T9 `converge.md`: AC → test results.
