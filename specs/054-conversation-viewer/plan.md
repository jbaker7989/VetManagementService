# Plan

Use additive SQLite DDL and synchronous transaction operations (K4/K5). Derive
context from the fixed Rx request envelope and consultation/run audit references.
Rebuild a missing/empty index during readiness; never change the permanent log.
Use SQL filters and bounded pages. Conversation cursors bind clinic, filter and
stable startedAt/conversationId ordering so new writes do not reorder old pages.
Record chain alerts idempotently inside a storage write using deterministic request
IDs. API uses existing authorization and fail-closed durable disclosure auditing.
Build tabs inside app.js History scope to avoid editing unowned HTML. Use DOM
textContent for message detail and guard/cancel stale loads with request gates.

Checklist/analyze: unit query/index derivation; SQLite integration atomicity/rebuild;
HTTP end-to-end validation, paging, scope and audit; Chrome tab/plain-text/banner.
