# Bug #344 · Make agent draft replacement failure-atomic

[GitHub issue #344](https://github.com/jbaker7989/VetManagementService/issues/344) was open when inspected. The reproduction candidate was `995896e2cad641134b263c9e0e2dcca3c3d5d401`. Implementation starts at `8a38a5cb3c1a2337380720f1bf13e85e6bf874c7` with the #341 handoff `8826459da57b8ab849f571398448d9a214c26dc4` integrated. The [five-blocker remediation plan](../../docs/plans/bug-remediation-five-blockers.md) contains the #344 requirements.

A failed staff Re-run can retire its prior pending draft before writing a replacement. A later close can also cancel a legacy insert-only draft before the original job has recovered, leaving the original job to call the model again.

## Acceptance criteria

- AC1. Retire prior pending drafts only when the replacement and its required proposal evidence commit with the retirement.
- AC2. Recover the original proposal after an insert or event interruption even if a later trigger has replaced it. The original job makes no additional model call.
- AC3. A failed replacement preserves the prior pending draft and its audit evidence.
- AC4. Unit tests cover the replacement decision and rollback at the insert and event boundaries.
- AC5. Test real SQLite and PostgreSQL before and after commit, checking proposals, audit events, job links, and model calls.
- AC6. Exercise authenticated visit close, the actual worker and Re-run. Show the prior draft remains reviewable during a failure and review is available once the replacement commits.
- AC7. Preserve #256 recovery, #257 attempt audit debt, #258 Re-run eligibility, clinic switches and tenant isolation.

## Clarify

AC1–AC3. A successful publication orders replacements within a clinic, visit and agent by the serialized commit. A review or expiry that takes or claims the previous draft first retains ownership. A prior job that already produced a durable result adopts it even after retirement. Adoption never retires a newer proposal. A proposal or retirement write that fails before commit rolls back the whole replacement. After an unknown commit outcome, recovery checks the admitted run's durable evidence before issuing another model call.

AC4–AC7. The two existing interrupted legacy states, insert only and insert with creation event but no row marker, remain supported. The clinic authority provides the time and serialization boundary. Synthetic clinical records and scripted model responses suffice.
