# Spec: zod 4 upgrade, remaining acceptance tests (#69)

**Type:** Bug, P1, security, 5 pts · **Round:** 10 (Claude D) · **Base:** `origin/main` 650b194
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-10.md` (branch `r10/plan`), section "#69"
**Advisory:** GHSA-mrhx-c7xc-m3w5, zod `<4.6.6` can exhaust memory validating oversized constrained collections.

## User story
As the clinic's operator, I want zod upgraded from 3.x to 4.6.6 or later, so that validating attacker-sized input
cannot exhaust server memory.

## State at the start
zod is already `^4.6.7` (Dependabot #117) and the migration to the zod 4 API is on `main`. The backlog check comment
on #69 (2026-12-25) lists what is left: no snapshot test of the `upsert_patient` and `upsert_visit` tool schemas, and
no test that an oversized collection is rejected in bounded time. This story writes those tests and records evidence
for the criteria that were already met.

## Acceptance criteria
- **AC1 Version and audit.** `package.json` has `zod` `^4.6.7`; the installed copy is at or above 4.6.6; and
  `npm audit --omit=dev` shows no zod advisory (output saved to `evidence/audit.log`).
- **AC2 zod 4 API, user-facing messages.** Every zod use runs on the zod 4 API. The messages users see (upload row
  errors, cost errors) are unchanged or deliberately changed and covered by tests.
- **AC3 Tool schema snapshots.** The JSON Schema the agent sees for `upsert_patient` and `upsert_visit`, produced by the
  runtime conversion (`lib/tools.js` `fromShape`, the MCP SDK's `toJsonSchemaCompat`), and the input schemas of every
  MCP tool in `agent-home/mcp/server.js` (as listed by `tools/list`), are stored in `test/fixtures/tool-schemas/*.json`.
  A test fails on any difference, prints a diff, and names the update switch `UPDATE_TOOL_SCHEMAS=1`. The office-charge
  and cents rules either survive in the converted schema or are enforced in code after it, and a test shows which.
- **AC4 Oversized collections.** For each zod-validated array that takes untrusted input (upload rows, cost lines,
  medications, treatment log, extra-label departures, and the MCP, integration-API and agent tool inputs), an input of
  100,000 items is rejected by its limit, within 2 seconds, with heap growth under 256 MB (measured with `--expose-gc`).
  The HTTP body limit rejects the realistic oversized payload before validation. Any array without a `.max()` gets one.
- **AC5 Suites.** `npm test` (with PostgreSQL 16), both eval replays, the browser tests and the Docker tests pass.

## Clarifications (decided here, nothing left for the coordinator)
1. **Before/after zod 3 comparison is impossible.** The upgrade predates this test, so the first snapshot is the
   baseline. The issue's "before and after" is satisfied going forward: any later change shows as a diff.
2. **Two schema views are snapshotted.** pi (`pi-upsert_patient.json`, `pi-upsert_visit.json`, from the tool objects)
   and MCP (`mcp-tools.json`, from a real `tools/list` over stdio). Both come from the same zod shapes in
   `lib/schema.js`; the snapshots show they are identical for the two upsert tools.
3. **Upload rows are not a zod array.** Each row is validated with `PatientRecord`; the row count is limited by
   `parseUpload` (`limitRows`, 500) before any zod parse, so that limit is what the test exercises.
4. **Memory is measured in a child process** (`node --expose-gc test/helpers/oversized-probe.js <case>`) so `npm test`
   needs no new flag and `package.json` is unchanged.
5. **No schema edits were needed.** Every untrusted array already has `.max()` (checked by a test that walks the
   converted schemas), so `lib/schema.js` and `agent-home/mcp/server.js` are unchanged.

## Non-functional and security rules
- Synthetic data only; no network beyond `npm audit`; the PostgreSQL password is generated and never committed.
- No edits outside the plan's file list for #69 (new test files and fixtures only).
