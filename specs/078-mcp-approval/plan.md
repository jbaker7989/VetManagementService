# Implementation plan

Read constitution, issue, machine authentication, clinic identity and session registry first. Reuse VET_API_CLIENTS credentials and machine-owned sessions; add propose to the parser only with coordinator authorization (msg_0fafcf8bd714). Do not trust request-supplied identity/session IDs.

Add integrationProposals.js to validate requests, keep bounded gate outcomes and drive the HTTP polling client. Reuse gate onRecorded to return 202 only after durable recording. Each proposal has a web workflow run ended at settlement; keep session alive while pending. Return redacted patient views and durably audit outcome disclosures.

MCP enforces a tool permission table at the traced boundary and keeps existing workflow evidence. Filter sensitive intake rows before schema normalization can drop unknown keys. Export intake's existing sanitize helper without changing its behavior, normalize each key through that helper and recursively inspect nested objects/arrays before matching the root segment. Inspect raw entries individually so normalization collisions cannot mask a sensitive field. Scoped writes await HTTP outcomes; local direct writes require explicit opt-in.

Clarify: scope permissions are opt-in on the web credential and default read/upload/propose on the MCP process. Cancellation maps to failed; gate failure is distinct from staff rejection. Terminal outcomes are retained ten minutes after settlement, exceeding the default five-minute timeout plus margin. Polling has a finite deadline and capped backoff. Checklist/analyze: creator isolation, machine-only transport, schema validation, audit failure closed, no direct fallback, prescriber/DEA unchanged, unit/integration/stdio e2e coverage, all required suites.
