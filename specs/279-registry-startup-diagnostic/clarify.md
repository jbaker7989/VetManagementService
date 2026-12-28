# Clarify: #279

1. **Is `lib/agents/registry.js` a behaviour-digest input?** No. `clinicalBehaviorFiles()` (`lib/eval/clinicalReport.js`)
   lists `agent-home/agents/clinic/agent.json`, `lib/agents/tools.js` and `lib/agents/budget.js`, and `rxBehaviorFiles()`
   (`lib/rx/behavior.js`) lists `agent-home/agents/rx-recommendation/*` and `lib/rx/*.js`. Neither lists
   `lib/agents/registry.js`, so the fix goes in the registry's error path, as the plan allows. No digest input changes.
2. **Reason vocabulary.** The plan's ten reasons, plus two the code needs: `unknown_callee` (the existing callee check) and
   `unreadable` (a missing or unreadable `agents/` directory or `agent.json`, for example permission denied or a directory
   with no `agent.json`). Both are closed codes and print no values.
3. **Exit code.** 1, the convention `lib/startupGuard.js` and the MCP server use for refused startup.
4. **Field paths.** A zod issue path is kept only for segments that are schema field names or array indexes. Record keys
   and unrecognised keys come from the file, so the path stops before them. Registry checks report the index of the
   offending entry (for example `allowedTools[3]`), never its value. A `JSON.parse` failure reports only its numeric position.
5. **Directory names.** The `<id>` in the diagnostic is the directory name, which the operator chose. Characters outside
   `[A-Za-z0-9._-]` are replaced with `?` and the name is cut to 64 characters, so it can't break the one-line diagnostic.
6. **Fixture seam.** The existing #55 e2e test already starts a copied tree (`lib/`, `server.js`, `agent-home/`), so no new
   agent-home override is added to `server.js`.
7. **Existing #55 tests.** Two assertions matched values from the file (`unknown tool.*bash`, stderr containing
   `direct_database_write`). AC1 forbids those values, so they now assert the closed reason and field path instead. Every
   case still has to fail for its own reason, so the check is not weaker.
