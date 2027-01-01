# Plan

Reproduce the six-attempt failure against the shipped nginx config with real PostgreSQL before changing selection. Then add regression tests at all three levels.

Use an opt-in upstream trace in the generated test config. Issue one session through `/api/session` and inspect a single `/livez` request with the issued ID in `X-Vet-Session`. Map the one observed address to the corresponding replica port, assign the owner and survivor roles, and run the existing scenario through the proxy. Reject missing, invalid, failed, and multi-attempt route observations.

Use an IPv4-only bridge fixture on Docker Desktop to match the IPv4 loopback listeners. A dual-stack gateway advertises two addresses for the same replica and can consume an extra nginx upstream attempt.

Run the focused unit, Docker nginx and PostgreSQL E2E suites, adjacent HA-03/04/05 and durable replica coverage, and the repeat gate. Compare the scenario assertions and proxy policy to the baseline before publishing a separate PR.
