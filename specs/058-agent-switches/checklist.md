# Requirements checklist: #58

- [x] Every issue criterion (I1–I4) has a refined AC and at least one mapped test (tasks.md).
- [x] Unit, integration (authenticated HTTP + SQLite authority) and end-to-end (production-shaped startup, browser) levels are present.
- [x] Default for a clinic without configuration is `off` (unchanged from #168), and an unknown stored value reads as `off`.
- [x] Every admission path listed in spec.md is gated server-side; the UI hiding is not relied on.
- [x] Refusals (non-admin, bad state, missing reason, other clinic) change nothing and are audited where an actor is known.
- [x] Audit metadata stays value-free (closed vocabularies only).
- [x] Off cancels queued jobs in the same transaction as the switch write.
- [x] In-flight work is never reported as cancelled; its proposal is marked instead.
- [x] Kill switch parsing is strict; a typo stops startup.
- [x] Synthetic data only; no model provider is called in tests.
- [x] Docs (`docs/devops/autonomous-agents.md`, `.env.example`, HTTP route inventory) updated.
