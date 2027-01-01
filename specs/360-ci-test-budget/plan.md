# Plan

Read the [cancelled PR #357 job](https://github.com/jbaker7989/VetManagementService/actions/runs/53161666358/job/164623396935) and compare it with the [completed PR #359 job](https://github.com/jbaker7989/VetManagementService/actions/runs/53145422988/job/164578267508). The jobs took 15m08s and 10m44s respectively. In #357, setup through PostgreSQL TLS took about 28s, the guarded suite took 14m02s, and compatibility ran for 35s before the job ran out of time.

Use the remediation plan’s 30-minute job cap. Allow 22 minutes for the guarded suite and retain the compatibility command’s 240-second limit. Give each command 15 seconds after TERM before forcing termination. If both exhaust their command deadlines, the job has at least 3m30s of its budget left for setup and teardown. The storage guard has about eight minutes above its slower observed duration.

Run the workflow tests against the old file before changing it. Run the same tests, a workflow syntax check, and the complete sequence against a disposable PostgreSQL 16 service with TLS once the file is updated. Use the regular dependency install and previous-release dependency install. Check the reason for every skip.

Publish a separate PR for #360. After the fix reaches main, refresh #357 from main and obtain a successful hosted test job on the resulting head. Record the exact head and job link before accepting AC4.
