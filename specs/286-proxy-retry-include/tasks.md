# Tasks: #286

- [x] T1 Reproduce on `r23/plan` (`evidence/reproduction.log`).
- [x] T2 Spec, clarify, plan.
- [x] T3 Red: unit, integration and e2e tests plus `test/helpers/replicaProxyRender.js`; `evidence/red.log`; commit `test: red tests for #286`.
- [x] T4 `deploy/replicas-retry.conf`, `deploy/replicas-retry-managed.conf`; the include in `replicas-proxy.conf` and `replicas-control.conf`; the Compose mount.
- [x] T5 `deploy/replicas-proxy-start.sh` render mode with validation and messages.
- [x] T6 `test/helpers/nginxHostRoute.js` mounts the HA-04 retry file.
- [x] T7 Documentation sentences.
- [x] T8 Green: `evidence/green.log`. Gates: `evidence/gates.log`.
- [x] T9 `converge.md`.

| AC | Unit | Integration | E2E |
| --- | --- | --- | --- |
| AC1 | `unit AC1: the managed retry policy is its own include ...`; `unit AC1: the start script refuses ...` | `integration AC1/AC3: an unsupported pool block shape ...` | `e2e AC1/AC3: a base without the retry include stops the proxy ...` |
| AC2 | `unit AC2: the rendered managed config ...` | `integration AC2/AC3: reformatted bases ...` | `e2e AC2: the Compose proxy's effective config ...` |
| AC3 | — | `integration AC2/AC3: reformatted bases ...`, `integration AC1/AC3: unsupported shape` | `e2e AC3: a tab- and CRLF-reformatted base ...` |
