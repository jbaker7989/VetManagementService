# #342 · Agent-hop reader rollout

[Live issue #342](https://github.com/jbaker7989/VetManagementService/issues/342), read 2026-12-30 at issue revision 2026-12-30T14:47:07Z.

| Ref | Revision |
| --- | --- |
| Plan | `a0219e537af959d9d4b8be30bc8cf96654fa99a0` |
| Reproduction code | `995896e2cad641134b263c9e0e2dcca3c3d5d401` |
| Unmodified prior app fixture | `87026260be40c646cbefa0ab0714e3fc517d3035` |
| Latest successful staging deployment recorded by GitHub | `08ca72e3388fd606c8bd02f3ac3e059b96d646b4` |

Apply the additive schema over a PostgreSQL authority with a live prior reader. The candidate can write a valid depth-1 hop that its verifier accepts. The prior app sees a different canonical message and rejects the same chain. During a transition, staff need accurate verification and archives across the release boundary.

## Acceptance criteria

- AC1: The expand-and-contract rollout keeps old readers able to verify new hop rows, or a database/application version gate prevents old and new readers from sharing hop-written data until the old version is drained.
- AC2: A real PostgreSQL mixed-version integration test writes a valid hop with the new app and verifies it with the prior app, including chain integrity and archive projection.
- AC3: Preserve legacy rows, released migration order, current verifier protections, and rollback/readiness behavior.
- AC4: A deployment or compatibility end-to-end test exercises the supported rollout sequence and proves no valid conversation is rejected.
