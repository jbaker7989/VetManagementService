# SEC-002 Delivery Board

Stages: **New** → **Development Ready** → **In Progress** → **QA** → **Completed**

- A story moves to *Development Ready* when its acceptance criteria are confirmed testable.
- *In Progress* means implementation is underway.
- *QA* means implementation is merged to the branch and tests are being written, run, and reviewed.
- *Completed* requires the story's tests to pass in `npm test`. Each story's tests move with the story.

Story definitions and acceptance criteria: [prompt-injection-no-login-feature-and-stories.md](prompt-injection-no-login-feature-and-stories.md).

| # | Story | Priority | Phase | Stage |
|---|---|---|---|---|
| 0 | Test harness and CI workflow | P0 | 0 | Completed |
| 1 | Restrict network exposure by default | P0 | 1 | **Done** |
| 2 | Origin / CSRF / DNS-rebinding protection | P0 | 1 | **Done** |
| 3 | Remove blanket project trust | P0 | 1 | Completed |
| 4 | Remove MCP `vet_agent_chat` | P0 | 1 | Completed |
| 5 | Validate and delimit uploaded data | P0 | 2 | Completed |
| 6 | Deterministic bulk intake | P0 | 2 | Completed |
| 7 | Server-enforced approval gate | P0 | 2 | Completed |
| 8 | Least-privilege tools per context | P0 | 2 | Completed |
| 9 | Always-on PII redaction | P0 | 2 | Completed |
| 10 | Stored data and tool output untrusted | P1 | 3 | Completed |
| 11 | Filename and upload size limits | P1 | 3 | Completed |
| 12 | Output filtering for exfiltration | P1 | 3 | Completed |
| 13 | Rate limiting and server-issued sessions | P1 | 3 | Completed |
| 14 | Harden the system prompt | P1 | 3 | Completed |
| 15 | Audit logging and anomaly alerts | P1 | 3 | Completed |
| 16 | Backups, versioning, rollback | P1 | 4 | Completed |
| 17 | Red-team and regression suite | P1 | 4 | Completed |

## Log

| Date | Change |
|---|---|
| 2026-10-16 | Board created; all stories New. |
| 2026-10-16 | Story 0 Completed (2 smoke tests pass). Stories 1-4 moved New → Development Ready → In Progress. |
| 2026-10-16 | Stories 1-4 moved In Progress → QA (8 tests written, 3 stable runs) → Completed. Carried forward: Story 4 criterion "MCP tools share validation, redaction and logging with HTTP" is delivered by Stories 5, 9 and 15 and must be verified there. Stories 5-9 moved New → Development Ready → In Progress. |
| 2026-10-16 | Story 5 Completed (12 intake tests). Story 6 in QA: deterministic path verified; its LLM-fallback approval criterion depends on Story 7. Stories 7-9 Development Ready → In Progress. |
| 2026-10-16 | Stories 7-9 QA complete (30 tests, stable 3x). QA flagged nested-contact redaction as a defect; rejected because the strict schema forbids such fields — test rewritten to schema-valid data. Story 6 Completed now that the LLM fallback is gated by Story 7. Stories 10-15 Development Ready → In Progress. |
| 2026-10-16 | Stories 10-15 went In Progress → QA (two rounds; round 1 flagged incomplete coverage, 2 defects fixed: scrubber forms, audit value masking) → Completed (48 tests, stable 3x). Known, documented non-goals: zero-width/percent-encoded/bare www. text is inert in the escaped UI. Stories 16-17 Development Ready → In Progress. |
| 2026-10-16 | Stories 16-17 went In Progress → QA (3 backup defects found and fixed: temp-file cleanup, restore-id path traversal, unbounded change log) → Completed. Suite: 57 tests, 25 red-team payloads (7 chat, 6 upload, 5 stored-field, 7 cross-site/transport), stable 3x. All 17 stories Completed. |
| 2026-12-08 | Stories 1 and 2 marked Done after the [network and request boundary follow-up](sec-002-stories-1-and-2-development-plan.md) passed 119 Node 24 tests, 16 Docker tests, and a Chromium browser check. |

## Follow-up bug stories

| Issue | Priority | Acceptance |
| --- | --- | --- |
| [#6 — Staff review of integration proposals](https://github.com/jbaker7989/VetManagementService/issues/6) | P1 | Integration proposals reach the staff review queue and machine credentials cannot decide them. |
| [#9 — Basic-auth ingress compatibility](https://github.com/jbaker7989/VetManagementService/issues/9) | P1 | Forwarded Basic credentials preserve browser access through the same-origin checks. Bearer validation remains strict. |
| [#8 — Storage readiness](https://github.com/jbaker7989/VetManagementService/issues/8) | P2 | Invalid collections and unwritable storage make readiness fail while liveness remains independent. |
| [#7 — Proxy backend rediscovery](https://github.com/jbaker7989/VetManagementService/issues/7) | P2 | The existing HTTPS proxy reaches a replacement app container at a different IP. |
| [#11 — Readiness for malformed clinic records](https://github.com/jbaker7989/VetManagementService/issues/11) | P2 | Readiness returns 503 for malformed entries in patient or visit collections and recovers after the records are corrected. |
| [#12 — Staff review after session expiry](https://github.com/jbaker7989/VetManagementService/issues/12) | P2 | The queue renews an expired staff session and reloads pending proposals. A decision requires a fresh staff click. |

### QA follow-up

At `f51fbeb`, 122 Node 24 tests, 17 Docker tests, and two Chromium tests passed. Separate probes reproduced both open issues:

- A synthetic patient collection containing `[null]` yielded `200` from `/readyz` and `500` from `/api/patients`.
- Simulated session expiry in Chromium left a stale integration proposal visible and did not renew the session after an approval attempt.
