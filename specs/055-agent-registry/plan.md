# Implementation plan

1. Inspect constitution, full round 7 plan and issue #55; preserve shared contract K3.
2. Add failing unit, integration and process end-to-end tests, and record the red run.
3. Implement a synchronous startup registry in lib/agents with strict zod validation, safe instruction paths, cross-agent checks, frozen definitions and a code-owned tool capability allowlist.
4. Add clinic/Rx agent.json definitions and wire existing instructions, tools, Rx role and timeout, and audit names to the registry without altering prompts or implementations.
5. Run focused tests, npm test and both eval replays; converge requirements, scope and evidence; make one local commit.

## Checklist and analysis

- [x] All four acceptance criteria have automated coverage planned.
- [x] Only story-owned existing files and new files are needed.
- [x] No new dependency, route, environment variable, storage or UI change.
- [x] No direct agent write capability, prompt discovery, model access or dynamic module reference is introduced.
- [x] Async storage callbacks are unaffected.
