# Tasks and acceptance mapping

- [x] Read constitution, round-one plan and issue; clarify missing API/schema scope with coordinator.
- [x] Unit tests: role/status visibility, prescription prefill/required values, corrections, every
      error-state message (AC1/2/5/6), no HTML sinks (AC7).
- [x] Integration tests: K5 status, server-only dose per option, audited clinical read with role
      denial/404, validated proposals with role denial/404, nothing saved before approval (AC1/2/3/5).
- [x] Browser E2E: injection rendered literally, open questions first, five-option cap; form and
      prescription confirmations travel through pending review (AC2/3/4/5/7).
- [x] Run failing tests before production edits and record evidence.
- [x] Implement optional schema fields, marked routes, DOM UI and styling from failing tests.
- [x] Converge: run focused tests, npm test, eval replay, browser suite and diff check.
- [x] Record final counts, coverage, limitations and scope extension; make one local coauthored commit.
