# Tasks for #304

- [x] Reproduce the three reported accepted inputs on `r29/plan`.
- [x] Specify AC1 and AC2, document clarifications, and check coverage.
- [x] Commit and record failing unit, integration and end-to-end tests.
- [x] Implement quote-aware scanning and validate retry arguments.
- [x] Run the same tests, awk compatibility checks, audit gate and diff check. Record results in `evidence/` and `converge.md`.

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | Hidden directives after quoted hashes, escaped quotes, real comments | Quoted hash refusals and valid comments under the real shell | Compose starts and passes `nginx -t` with the quoted header, then refuses an unsafe variant |
| AC2 | `off`, invalid tries and positive cases | Rejected retry policies and accepted CRLF/multiline policy under the real shell | Compose startup refuses `off` and unlimited tries with a script diagnostic |
