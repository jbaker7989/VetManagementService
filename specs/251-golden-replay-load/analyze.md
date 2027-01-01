# #329 analysis

| Requirement | Test and evidence |
| --- | --- |
| 329-AC1, explicit depth and hidden start-up | Unit verifies the gate waits for a real ready message. The CLI regression preserves fork order and verifies zero wait for the deliberately gated worker. |
| 329-AC2, small host | The full warm and cold comparison runs at a stubbed two CPUs. A separate warm replay runs at a stubbed one CPU. |
| #251 AC2 and AC4, safety, determinism and cleanup | The full replay retains 36 scored cases and compares totals, checks timing entries and then checks the empty temp directories. The stalled IPC integration test verifies the deadline and real child cleanup. |

PR #345 already fixed the original live-median failure mode on `main`. The added red CLI regression targets the remaining inability to prove readiness under a controlled start-up delay. A separate negative control disables spare creation to verify the CLI test still detects a functional regression.
