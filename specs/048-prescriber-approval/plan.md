# Implementation plan

K1: pure prescriberRequirement(proposal, { roster }) returns required, prescribedBy, staffId, reason. Resolve names with rosterName. All Rx medications must resolve to one prescriber; unresolved or multiple identities fail closed.

Keep proposal parameters in the approval gate. Derive current requirement from proposed fields and current visit, expose per-actor status, and enforce it again in approve before claiming or applying. HTTP records denied approval decisions before sending 403; rejection retains existing actor evidence. Configure the gate from createApp's clinic identity and roster so integrations share the same policy. Roster validates links synchronously at startup and on each reload.

Clarify: prescribedBy uses nullish fallback just like completePrescriptions; reject all multi-prescriber Rx proposals as no single actor can sign them. Staff identity, clinic and veterinarian role must match. Local mode bypasses approval restrictions, but still marks Rx proposals. No new routes or environment variables.

Checklist/analyze: map all six criteria to unit, real datastore/HTTP/OIDC integration, and browser tests; ensure denied approvals remain queued, audit outage prevents decision, stale roster is rechecked, and the UI never re-enables a forbidden Approve button.

Scope authorization: coordinator msg_48acea0207fa permits a small startup-validation block and imports in server.js createApp in addition to the listed approval routes/payload.

Review clarification (coordinator msg_8bba232134db): the datastore is append-only
for medications. Keep the original all-submitted-Rx gate and selective identity
resolution; do not compare, filter or deduplicate medications against storage.
Test existing Dr. A medication plus a proposal containing only new Dr. B entries,
non-medication edits without medications, and a proposal containing two
prescribers. Give multiple_prescribers a specific actionable card/API message.
