# Analyze #16

Preimplementation: issue ACs map to spec and cycle plan; public API/ownership is defined in shared contract. Remaining validation is concrete test names and source inspection by Claude owner. Check migration/recovery compatibility and ensure every failure path retains trusted clinic/actor boundaries. Update this document with gaps or conflicts before implementation; unresolved gates prevent Done.

## Analysis before implementation (Claude)
- Coverage: AC1→unit route-inventory; AC2→controlled ordering/outage HTTP tests + real-store outage integration + E2E reopen; AC3→unit allowlist + real-store denial integration + E2E spoof check. No AC without a test at each level.
- Gaps found in existing code: reads logged to stdout after/without awaiting; raw `err.message` returned on 500; unbounded collection responses (contract 100-ID maximum); OIDC session issued before audit; denials fire-and-forget; no request IDs.
- Contract conflicts/ambiguities: exact appendAuditEvent input keys and getAuditHealth shape not pinned (clarify.md 1–3); "return no unrecorded protected scope" resolved by paging rather than truncation; approve causation link requires approvalGate (outside ownership).
- Dependency: #15 not committed at implementation time; real-boundary tests are expected RED until integration; a local uncommitted shim was used only to exercise them (evidence/simulation-*.log).
- Risks: denial flood into durable store (bounded per action/window); hung store blocks responses (relies on #15 finite busy timeout); Docker/health probes fail closed until #15 provides the audit interface.

## Follow-up analysis (coordinator review of d0c15de)
- Gap: paging at 100 silently truncated the existing UI → fixed in public/app.js via public/paging.js; RED browser evidence shows 100 rows/p-105 missing.
- Gap: 415 and other refused requests (malformed JSON, oversized, session, rate limit, unknown route, invalid query) were not durable → request_rejected on every path; inventory lists reason:status per route.
- Gap: contact 404 unrecorded → failure outcome.
- Gap: 60/window suppression discarded required evidence → removed; one durable event per covered denial.
- Integration defect (found by #15 E2E): one requestId reused across upload rows → REQUEST_CONFLICT → per-row deterministic IDs with request causation.
- Contract check against real #15: its reason vocabulary lacked media_type/too_large/rate_limit (events would be rejected → lost denial evidence); switched to invalid_request/rate_limited with status.
- Genuine #17 items only: per-tool scope inside agent turns; causation link from review event into the store transaction (approvalGate); background job events.
