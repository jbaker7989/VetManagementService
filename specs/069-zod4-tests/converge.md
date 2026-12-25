# Converge: #69 zod 4 upgrade, remaining acceptance tests

Base `origin/main` 650b194. Node v24.20.0, zod 4.6.7 (one deduped copy), `@modelcontextprotocol/sdk` 1.32.3,
`@earendil-works/pi-coding-agent` 1.11.0, PostgreSQL 16.15 (`postgres:16`, throwaway). Synthetic data only.

| AC | Result | Evidence |
|---|---|---|
| AC1 version and audit | Met (before this story; now tested). `package.json` has `zod` `^4.6.7`; 4.6.7 is installed and is the only copy (`npm ls zod`). `npm audit --omit=dev` lists no zod advisory. The only remaining advisory is the `semver` one under pi (2 moderate, #68, blocked upstream). | unit "zod is ^4.6.7…"; `evidence/audit.log` |
| AC2 zod 4 API, messages | Met (before this story). Upload row messages are worded in `lib/intake.js` (`issueMessage`), not by zod. Cost messages come from `lib/billing.js`. Both are covered by existing tests, and the new tests check the cents, negative-charge, discount-reason and line-count messages again at the pi tool and MCP entry points. | `intake.test.js`, `billing.test.js`, `discounts.test.js`, `approval-bill-preview.test.js`, `dependency-compatibility.test.js`; unit "pi upsert_visit tool enforces…"; e2e "whole cents" |
| AC3 tool schema snapshots | Met. `test/fixtures/tool-schemas/pi-upsert_patient.json` and `pi-upsert_visit.json` come from the pi tool objects (`lib/tools.js` `fromShape`). `mcp-tools.json` holds all six MCP tools from a real stdio `tools/list`. Any difference fails with a line diff that ends with "re-record with UPDATE_TOOL_SCHEMAS=1 npm test and explain the difference in the PR". | unit "match their snapshots", "a schema difference fails…"; e2e "lists exactly the snapshotted…"; `evidence/red.log` (missing, then description drift with a diff) |
| AC4 oversized collections | Met. 100,000 items are rejected by the limit, with one issue rather than one per item, at all seven entry points: visit costs, medications, treatment log, extra-label departures, the integration proposal parser, pi tool validation and upload rows. The worst case is pi: 122 ms and 59 MB of heap. Every zod case takes about 1 ms and under 1 MB. Over HTTP, the realistic 100,000-line payload (about 4.5 MB) gets a 413 from the body parser before validation. A compact payload of 100,000 `{}` that fits under 1 MB gets a 400 from `.max()`. Neither queues a proposal. Over MCP stdio, 100,000 cost lines and 100,000 upload rows are refused in under 2 s, nothing is written, and the server keeps answering. Every array in the tool schemas has `maxItems`, so no `.max()` was added. | unit "every array… maxItems", seven "100,000 items in …" probes; integration 413 and 400; e2e AC4; `evidence/green.log` (measurements) |
| AC5 suites | Met. See the results below. | below |

## Schema findings (for the PR)
- **No before and after comparison with zod 3.** The upgrade (Dependabot #117) came before this test, so a zod 3
  snapshot cannot be made from this tree. The recorded snapshot is the new baseline. From now on, any change to what
  the agent or MCP clients see shows up as a diff.
- **The pi and MCP schemas for `upsert_patient` and `upsert_visit` are identical.** Both use the same zod shapes and
  the same SDK conversion, and both include `"$schema": "http://json-schema.org/draft-07/schema#"`.
- **What survives the conversion:**
  - all `maxLength` and `maxItems` limits (costs 51, medications 50, treatment log 50, departures 1 to 4);
  - `quantityDispensed` `exclusiveMinimum` and `maximum`;
  - the enums, including `office-charge`, so a saved bill can be resent unchanged;
  - every `.describe` text, including "Do NOT add an 'office-charge' line yourself; the server computes it from the vet fee".
- **What does not survive:** `.refine` and `.superRefine` have no JSON Schema form, so they are absent from the schema.
  `amount` is a plain `{ "type": "number" }`. The dropped rules are:
  - whole cents;
  - discount sign and reason;
  - nonnegative charges;
  - the 50-line cap that excludes the office charge;
  - a nonnegative bill total;
  - the quantity pair;
  - Latin-letter medication names;
  - "name and species required" on upload rows.
- **The rules are still enforced in code after the conversion:**
  - **pi:** `upsert_visit.execute` runs `costsError` before any proposal exists (unit test; mutation run 2 shows the
    test fails without it).
  - **MCP and the integration API:** they validate with the zod shapes, so the refinements run (e2e cents refusal).
  - **Store:** `applyOfficeCharge` drops any office-charge line the caller sends and computes its own (integration test).

## Arrays reviewed for `.max()` (AC4)
- **Untrusted input, all bounded:**
  - `lib/schema.js`: `treatmentLog` (50), `medications` (50), `costs` (51), `extraLabelDeparture` (4).
  - Upload rows: `limitRows` (500) runs before any zod parse.
  - The MCP and integration inputs use the same shapes.
- **Model output, already bounded:** `lib/agents/specialists.js` (40 and 50) and `lib/rx/recommendation.js` (5),
  except `recommendation.js` `species` (`.min(1)` with no `.max()`). It is out of this item's file list and is not
  untrusted user input; it is a follow-up candidate.
- **Operator or code configuration, not untrusted:** the veterinarian roster (`lib/veterinarians.js`, no `.max()`),
  the agent registry, the fee schedule, the archive policy (bounded), and the eval fixtures.
- **MCP `bulk_intake.content`** is a string with no `maxLength` in its schema. `parseUpload` refuses more than 1 MB
  before parsing, and the e2e test covers that path. Stdio has no HTTP body limit. A schema `maxLength` would be
  defence in depth, but changing `agent-home/mcp/server.js` for it is outside "only to add missing `.max()` limits"
  on arrays, so it was left unchanged and noted here.

## Decisions and deviations
- **No production file changed.** No array lacked a `.max()`, so `lib/schema.js` and `agent-home/mcp/server.js` are
  untouched. The commit holds only new files: three tests, two test helpers, three fixtures and this spec folder.
- **Memory is measured in a `--expose-gc` child** (`test/helpers/oversized-probe.js`). This keeps `package.json` and
  the `npm test` command unchanged.
- **The server starts in the new tests set `VET_MODE=development`.** This follows K1, so the tests keep working after
  #190 merges.
- **The red evidence is partly mutation based.** On `main` the oversized protection already holds, so those tests
  cannot fail first. Run 1 fails on the missing snapshots. Three temporary, reverted mutations show the other tests
  catch a regression:
  - costs `.max()` removed: 8 tests fail;
  - the tool's cost check removed: 1 test fails;
  - a description changed: both snapshot tests fail, with a diff.
- **Observations for follow-up (not fixed here):**
  - `lib/schema.js:155` still uses the deprecated zod 4 alias `z.ZodIssueCode.custom`. It works; `"custom"` is the
    zod 4 spelling.
  - pi's validation error echoes every received argument, about 6 MB for 100,000 lines. This is the 59 MB heap figure
    above, inside the bound, and is upstream behaviour in `@earendil-works/pi-ai`.

## Test results
**RED** (`evidence/red.log`):
- Run 1, before the fixtures: 19 tests, 17 pass, 2 fail. Both failures are the snapshot tests: "…mcp-tools.json is
  missing", "…pi-upsert_patient.json is missing".
- Mutations: 8 fail, 1 fails and 2 fail, as listed above.

**GREEN:**
- New tests (`evidence/green.log`): 19 tests, 19 pass.
- `npm test` with `VET_PG_TEST_URL` (PostgreSQL 16.15, `--test-concurrency=2`): 1353 tests, 1353 pass, 0 fail,
  0 skipped.
- `npm run test:eval -- --replay`: PASS, capture 100.00%, safety 100.00%, 36 cases.
- `npm run test:eval -- --suite rx --replay`: PASS, 24 cases, every gate 1.0.
- `npm run test:browser` (with `QA_CHROME`, Google Chrome): 49 tests, 49 pass.
- `npm run test:docker`: 25 tests, 25 pass, 0 fail, 0 skipped.
