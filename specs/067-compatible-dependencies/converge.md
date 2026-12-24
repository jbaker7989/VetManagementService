# Converge (developer pre-converge)

| Requirement | Plan item | Implementation | Evidence | State |
| --- | --- | --- | --- | --- |
| AC1 | npm audit fix, ranges preserved | package-lock.json only | audit-fix.log, lockfile-version-changes.txt, fresh-npm-ci.log, unit/integration tests | Developer converged |
| AC2 | resolved/residual identities | lock patches 29 advisories | pre/post audit JSON, advisories.md, gate log, 3 RED->GREEN tests | Developer converged |
| AC3 | full regressions | none needed | npm-test.log, test-browser.log, eval logs | Docker + independent reruns pending Codex |
| AC4 | MCP stdio/HTTP behavior | none needed | green.log (integration + e2e) | Developer converged |
| AC5 | PR lists advisories | advisories.md | — | Pending Codex PR |

Final converge after Codex's independent gates and review.
