# Plan: #51 MA-09

| Area | File | Change |
|---|---|---|
| Roster (K3) | `lib/veterinarians.js` | `isValidDeaNumber`, `deaRegistrationProblem(vet, date)`; roster schema gains both-or-neither DEA fields |
| Schedule (K2) | `lib/rx/dea.js` | `scheduleForEntry(entry, { catalog })` |
| Sign-off (K2) | `lib/prescriberGate.js` | `needsPrescriberSignOff`; `prescriberRequirement(proposal, { roster, scheduleOf })` |
| Approval | `lib/approvalGate.js` | Queue status and approve use the predicate; the approve call passes a trusted `controlledApproval` context (prescriber, reviewer ID) to the store; the diff previews `deaSchedule` on scheduled medications for the card |
| Fields (K1) | `lib/schema.js`, `lib/prescriptions.js` | `quantityDispensed`, `quantityUnits`; `deaSchedule`, `deaRegistration` server-set |
| Rules and log | `lib/controlledSubstances.js` (new) | Quantity rules, per-entry problem list, row hash, chain verify, export query parsing, CSV |
| Store | `lib/store.js` | Replace the hard block; enforce R4 inside `applyVisit`; write log rows in `commitChangeIn`, same transaction; `listControlledSubstanceLog`, `verifyControlledSubstanceLog` |
| Storage (K4) | `lib/storage/sqliteAuthority.js` | Exact DDL, triggers, `insertControlledSubstance`, `lastControlledSubstanceHash`, `listControlledSubstances` |
| HTTP | `server.js`, `lib/httpAudit.js` | Export route; Rx proposal route refuses scheduled drugs; roster route hides DEA fields; inventory entry |
| UI (K7) | `public/app.js`, `public/rx.js` (one string, approved) | `scheduleChip`, used on the prescription list and approval card |
| Data and docs | `agent-home/veterinarians.json`, `docs/devops/production-runbook.md` | Clearly fake example DEA numbers; DEA section |

**Trust boundary.** `controlledApproval` reaches the store only through the approval gate's own `apply` context (server code). Request bodies, tool parameters and MCP input cannot set it. Direct writes (local MCP direct-write mode, scripts) have no approval, so scheduled entries are refused there.

**Local development mode.** The gate still reports "Local development approval" for scheduled entries and allows any reviewer, as for `fdaReference` entries today. `approved_by` is the reviewer's ID, or `local-development` when the local actor has none.

**Hash.** `sha256(prev_hash + stableStringify({ entry_id, visit_id, patient_id, drug_name, fda_reference, schedule, quantity, units, prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash }))` with `stableStringify` from `lib/auditEvents.js` (the `agent_messages` canonicaliser).

**Tests.** Unit: `test/controlled-substances-unit.test.js`. Integration (real SQLite, real gate): `test/controlled-substances-integration.test.js`. End-to-end (real HTTP and OIDC): `test/controlled-substances-e2e.test.js`. Browser: `test/browser/controlled-substances.browser.test.js`.
