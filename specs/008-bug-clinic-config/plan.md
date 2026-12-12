# Plan #25

Follow the committed cycle2 architecture/ownership contract. First reproduce missing-config anonymous200 using retained real bound storage; fix policy guard without changing unbound local mode.

Tests first: named new unit, actual datastore integration and normal-entry E2E. Capture expected RED before production change, then implement, focused GREEN, analyze gaps and converge. Preserve all existing OIDC and domain callers. Commit only assigned production sections and artifacts, no push or issue closure. Coordinator independently verifies focused/fullNode/Docker/browser and then marks Done before independent Claude review.
