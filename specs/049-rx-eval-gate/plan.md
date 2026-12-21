# Implementation plan

Follow K1-K6 without implementing other stories. Add Rx runner/scorer and synthetic recorded responses validated against the real bundled catalog. Score raw citations before filtering, then score usable validated options. Use the normal Rx agent entry point for live evaluation in isolated temporary stores. Hash complete reports; only complete passing live runs on configuredModel can be recorded for enablement.

Persist reports as protected validation messages and enable/disable decisions as rx.enablement audit events, using existing store APIs. Read the latest successful decision and referenced immutable report. Check the gate at both HTTP and the production agent wrapper. Keep server edits to admin routes and the gate. CI adds Rx replay/live commands. Tests first: scorer unit metrics, catalog replay integration, real-store enablement, authenticated HTTP end-to-end admin/consult boundaries.

Clarify: no report expiry was requested; every live run must cover the whole checked-in suite. Cross-species rejection is a separate expected-to-pass-after-#71 test until that validator exists. Analyze: no schema or other story-owned file changes required.

Review follow-up: preserve dotenv as the first server dependency, group the enablement import with Rx dependencies in agentSession, and memoize the process-lifetime suite/threshold policy promise (including derived suite digest and case IDs). Stored reports still undergo integrity and policy checks, and model checks remain dynamic. Add import-order regression, policy promise identity/changed-suite integration coverage, and failing-denial-audit HTTP coverage; rerun the full Node suite and both replays.
