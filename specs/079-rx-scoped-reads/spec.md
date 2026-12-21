# #79: Scope Rx reads to the consulted patient

Issue: https://github.com/jbaker7989/VetManagementService/issues/79
Binding plan: round 2 section 1 and shared contract K3.

An Rx consultation must never disclose another patient's record through its tools
or persist such disclosed data in agent response/validation messages.

Acceptance criteria:
1. Bind Rx tools to trusted consultation patientId and visitId. Keep existing
   tool names. Reject other IDs and every name lookup with the tool error
   "Only the consulted patient can be read". Return no protected data.
2. Record refused calls through durable workflow tool outcomes: denied with
   closed reason out_of_scope, with no record scope or untrusted input text.
3. Screen Ask Rx question text with audit.screenText before consulting, using
   the same injection detector and audit event as chat and upload.
4. Preserve clinic chat's unscoped reads and Rx catalog reads.

Clarify: missing lookup IDs may use the bound patient; names are never resolved
in scoped mode, even with a valid ID. IDs match exactly (case and whitespace
variants fail closed). list_visits returns the consulted patient's history,
not just the current visit. No new route or UI change is required.
