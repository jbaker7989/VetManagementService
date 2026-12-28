# #297 tasks

- [x] T1 Reproduce on `r25/plan`: CLI `workerBootMs`, per-module import cost and a CPU profile (`evidence/repro.log`).
- [x] T2 Prototype and measure options (c1) and (c2); record (a), (b) and (d) (`clarify.md` Q2).
- [x] T3 Red tests, committed alone (`evidence/red.log`):
  - U1 `297 unit: the bundle is used for replay runs only…` (AC1 scope: replay only; isolation unchanged for live and synthetic)
  - U2 `297 unit: only an intact bundle whose every input is unchanged is fresh…` (AC1, R4)
  - U3 `297 unit: a run builds once, reuses a fresh bundle, rebuilds…` (AC1, R3, R4)
  - U4 `297 unit: modules keep their own location…` (AC1, R4)
  - I1 `297 integration: bundled pre-warmed cases each get a fresh worker and directory…` (AC1 isolation, R3, R5)
  - I2 `297 integration: a corrupt bundle is rebuilt before the next fork…` (R3, R4)
  - I3 `297 integration: a run with a compile cache builds its bundle inside it…` (R3; added after the first green run, when the existing #292 e2e test caught a new SIGKILL leftover)
  - E1 `297 end-to-end: bundled replay workers boot in at most half the time…` (AC1, R5, digest)
- [x] T4 Implement `lib/eval/workerBundle.js`, then wire it into `createEvalLauncher` and `scripts/eval.js`.
- [x] T5 Declare `esbuild` as an exact devDependency; audit gate.
- [x] T6 Green (`evidence/green.log`); existing eval tests of the touched modules; `characterize.log` (boot and RSS); report hash and digest logs.
- [x] T7 Document in `docs/devops/eval-suite.md`.
- [x] T8 `converge.md`, `gates.log`.
- [ ] T9 (validator) AC2: case 29 under `docker --cpus=4` at 16 loops per core.
