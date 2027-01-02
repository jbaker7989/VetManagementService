# #302 Tasks

- [x] T1 Reproduce invalid startup and retained idle keys on `r28/plan`.
- [x] T2 Add red tests and evidence.
  - AC1 unit: match the shared settings defaults and explicit overrides; integration: reject invalid inputs and enforce valid bounds in the real MCP audit tracker; e2e: test startup refusal over stdio.
  - AC2 unit: verify one sweep per unref'd tick and cancellation. Integration: verify the shared tracker bound. E2E: issue stdio reads, allow expiry with no calls, and check normal shutdown.
- [x] T3 Wire shared settings, guarded startup, and timer lifecycle.
- [x] T4 Record green tests and targeted gates, then converge.
