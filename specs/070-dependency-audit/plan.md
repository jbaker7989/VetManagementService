# Plan

Pure lib/auditGate.js validates npm audit v2 output and dated exceptions with injected now(). scripts/audit-gate.js invokes only the public npm registry, reads the allowlist, writes a sanitized Markdown summary and fails closed on command/schema failures. Test through a fake npm executable for offline CLI coverage. Weekly workflow uses a separate issue-report script tested with a fake GitHub client; exact-title lookup across all states and serialized runs prevent duplicates.

Coordinator authorized production/catalog runbook updates; #101 runtime minimum checks remain unchanged. Seed real advisories from the 2026-12-22 public npm registry response, with issue #67/#68/#69 links and expiry 2027-02-20 (60 days). No dependency upgrades, routes, environment configuration, repository settings or live issue writes.

Checklist/analyze: AC1 unit plus subprocess boundary; AC2 malformed/expiry boundaries; AC3 executable issue-report integration; AC4 workflow assertions and actionlint. No UI work.
