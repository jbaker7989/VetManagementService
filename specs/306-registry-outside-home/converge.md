# Converge for #306

Branch `r29/306-registry-outside-home` from `r29/plan` (`1713a47`). The red commit is `03601da` and the implementation commit is `0dc0855`.

## Reproduction

On the plan base, a valid synthetic `clinic` definition loaded through an outside `agent.json` link and through an `agents/` parent linked outside the home. The direct `agents/clinic` directory link was already rejected, with `unexpected_entry` and the directory name. After the fix, all three paths are refused with `outside_home` and the relative file name `agents/clinic/agent.json`. [Fixture](evidence/reproduce.mjs) · [Plan base output](evidence/reproduction.log) · [Fixed output](evidence/reproduction-after.log)

## Acceptance coverage

| Criterion | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | #279 closed-reason test includes `outside_home`. #306 checks that neither outside path reaches definition I/O and that a mocked Linux descriptor outside the home is closed before reading. | #306 rejects an outside file, direct directory, and linked parent. It permits relative links inside a linked home and reports `unreadable` for dangling and cyclic links. | #306 starts `node server.js` with each direct link shape. It asserts exit 1, one reviewed stderr line, an empty stdout and no target path, file content or stack. |
| AC2 | #306 simulates both definition file and direct directory links. | #306 uses real temporary homes with both links and a linked parent. | #306 runs both links through the server entry point. |

## Verification

- Red on the plan-base loader with the test changes. Node counted 20 tests and subtests, with 4 passed and 16 failed. The base either loaded the definition or returned the old reason. [Red log](evidence/red.log)
- Green on Node 24.20.0 on macOS. The changed diagnostic file passed 20 of 20. The targeted eight-file gate passed 108 tests, failed zero and skipped five existing PostgreSQL cases. The audit gate and Git diff check passed. [Green log](evidence/green.log) · [Gate commands and counts](evidence/gates.log)
- Spec checklist and consistency review complete. Both verbatim acceptance criteria map to implementation, tasks and passing tests. The #279 closed vocabulary and sanitized file path cover the new refusal, and the runtime change is confined to `lib/agents/registry.js`. The behaviour digest input lists exclude the loader and the diff includes no digest inputs.
- Files outside the loader area are `test/registry-startup-diagnostic.test.js` and the artifacts in this story directory. The existing diagnostic assertions still check the full closed reason list and the full startup message.

## Finding left open

**Low.** Hosts without the Linux procfs descriptor path check retain a parent-directory race between resolution and open. The check uses the canonical path and a no-follow open where the platform supports it. Exploiting the remaining race would require concurrent host write access. The local run used real macOS symlinks and a mocked Linux descriptor check.
