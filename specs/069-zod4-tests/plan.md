# Plan: #69 zod 4 remaining acceptance tests

## Where the schemas come from
- `lib/schema.js` defines `patientFields`, `visitFields` and `PatientRecord` once.
- **pi agent:** `lib/tools.js` `fromShape(shape) = Type.Unsafe(toJsonSchemaCompat(z.object(shape)))`. pi validates tool
  calls against that JSON Schema (`validateToolArguments` in `@earendil-works/pi-ai`), not with zod.
- **MCP:** `agent-home/mcp/server.js` passes the zod shapes as `inputSchema`; the SDK converts them for `tools/list`
  and validates calls with zod (refinements included).
- **HTTP integration API:** `POST /api/integrations/proposals` parses with `z.object(visitFields).strict()` after the
  1 MB express JSON limit (`MAX_UPLOAD_BYTES`).
- **Uploads:** `parseUpload` (1 MB, 500 rows) then `PatientRecord.safeParse` per row.

## Approach
1. **Snapshot helper** `test/helpers/toolSchemaSnapshot.js`: canonical JSON (sorted keys), an LCS line diff, a failure
   message that ends with the `UPDATE_TOOL_SCHEMAS=1` instruction, and update mode that writes the fixture.
2. **Oversized probe** `test/helpers/oversized-probe.js`: one case per entry point, 100,000 items, run in a
   `--expose-gc` child; reports rejection, issues, time and heap growth (after GC of the input, before GC of the
   validation's garbage, so it over-counts).
3. **Tests, three levels:**
   - Unit `test/zod4-unit.test.js`: pi snapshots, helper diff behaviour, converted-schema rules, the tool's cents and
     charge checks before proposing, the "every array has maxItems" walk, the seven oversized probes, the zod version.
   - Integration `test/zod4-integration.test.js`: tool → real store office-charge recomputation; HTTP 413 before
     validation for the realistic payload; HTTP 400 by `.max()` for a compact payload under the limit; no proposal.
   - E2E `test/zod4-e2e.test.js`: real stdio MCP server, `tools/list` snapshot, cents refusal, 100,000 cost lines and
     100,000 upload rows refused in bounded time with nothing written.
4. **Red first:** run before the fixtures exist (snapshot tests fail as missing). The oversized behaviour already holds
   on `main`, so mutation runs (remove the costs `.max()`, remove the tool's cost check, drift a description) are
   recorded to show the tests fail when the protection is removed.
5. **Green:** record fixtures with `UPDATE_TOOL_SCHEMAS=1`, run every suite, save `npm audit --omit=dev`.

## Files
New only: `test/helpers/toolSchemaSnapshot.js`, `test/helpers/oversized-probe.js`, `test/zod4-*.test.js`,
`test/fixtures/tool-schemas/*.json`, `specs/069-zod4-tests/**`. No production file changes.

## Risks
- Timing bounds on a loaded host: the measured times are well under 2 s (milliseconds for zod, ~150 ms for pi), and the
  probe times only the validation call, not process start.
- The pi validator echoes all received arguments in its error text (about 6 MB for 100,000 lines). It stays far inside
  the heap bound; noted in `converge.md` as an upstream observation.
