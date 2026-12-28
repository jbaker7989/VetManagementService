# Spec, plan and task consistency

| Criterion | Policy and coverage | Completion evidence |
| --- | --- | --- |
| AC1 | The recorder captures mutations and the checker applies a narrow path allowlist. The npm gate runs the full suite, including the recorded HTTP session. Unit and real-process tests exercise the recorder and rejection path. | Red and green test output, full-suite guard output |
| AC2 | The inventory tests scoped stores through reopened authorities. The server restart proves normal workflows are wired to durable state. The source check requires review of new persistent-scope Map and Set allocations. | Inventory, reopen and restart tests in the red and green runs |

## Checklist

- [x] The acceptance criteria match the issue text.
- [x] Each criterion has unit, integration and end-to-end coverage in the plan and tasks.
- [x] The tests use fabricated data, isolated database fixtures and no live model calls.
- [x] Native or external filesystem writes are outside the Node recorder's API boundary.
- [x] PostgreSQL and SQLite have separate expectations for the temporary data directory.
