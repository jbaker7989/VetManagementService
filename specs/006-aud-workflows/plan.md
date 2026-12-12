# Plan #17

Follow the committed cycle2 architecture/ownership contract. Preserve verified initiator/executor/reviewer and closed event metadata across actual tool, approval, MCP and background boundaries.

Tests first: named new unit, actual datastore integration and normal-entry E2E. Capture expected RED before production change, then implement, focused GREEN, analyze gaps and converge. Preserve all existing OIDC and domain callers. Commit only assigned production sections and artifacts, no push or issue closure. Coordinator independently verifies focused/fullNode/Docker/browser and then marks Done before independent Claude review.
