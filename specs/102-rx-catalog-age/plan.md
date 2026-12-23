# Plan

Implement K3 in lib/rx/catalogAge.js with a shared manifest loader, strict date
validation and UTC date arithmetic. Inject now and manifest into app, agent and
smoke. Validate env during app construction. Check age before consultation work;
pass the same snapshot into the real agent for response and validation consistency.
Keep deployment enablement separate from catalog blocking in status so existing
UI loading can show a disabled Ask Rx with the reason. Use existing routes only.
Store stale in validation content JSON; no message schema migration is needed.

Clarify: future source dates have age zero; malformed manifest dates fail closed
at startup. No added service/settings/model calls. Checklist/analyze: map ACs to
unit, real-store HTTP integration, agent integration and browser tests; preserve
switch, role, audit and readiness behavior. Owned scope is round 3 section 2.
