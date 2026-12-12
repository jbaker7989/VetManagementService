# Plan #24

Read constitution, cycle3 detailed architecture/shared ownership/interfaces/edge cases and relevant prior review before dispatch. Real defect reproduced: two Node processes create two open visits; implementation waits Claude capacity and cycle2 review gate.

1. Reconfirm prerequisite tree and shared API/ownership contract before any workers.
2. Write >=3 distinct new automated tests (unit, real integration, normal entry E2E) and capture expected RED first.
3. Claude implements full acceptance including identity, failure, resource, migration and rollback limits.
4. Capture GREEN and AC map; Codex independently executes integrated and full relevant gates.
5. Done updates, independent Claude review/fixes, Codex rerun and final push/SHA verification follow in order.

No fabricated immutable storage, product-policy approval or mocked essential boundary may replace a gate.
