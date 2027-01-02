# #302 Tasks

- [x] T1 Reproduce invalid startup and retained idle keys on `r28/plan`.
- [ ] T2 Add red tests and evidence.
  - AC1 unit: match the shared settings defaults and explicit overrides; integration: reject invalid inputs and enforce valid bounds in the real MCP audit tracker; e2e: test startup refusal over stdio.
  - AC2 unit: verify one bounded batch per unref'd tick and cancellation; integration: unchanged shared tracker bound; e2e: issue stdio reads, allow expiry with no calls, and check normal shutdown.
- [ ] T3 Wire shared settings, guarded startup, and timer lifecycle.
- [ ] T4 Record green tests and targeted gates, then converge.
