# #54 MA-12 Agent conversation viewer

AC1: Admin History has an Agent conversations tab with newest-first cursor paging,
showing date, agent pair, patient/visit identifiers, initiator and outcome.
AC2: Opening a conversation shows ordered request/response/error/validation text,
message IDs and hashes. Content is escaped plain text; scripts cannot execute.
AC3: Both protected routes disclose the whole-log chain result. Broken chains show
the first broken row and persist one alert audit event per broken row.
AC4: Message filters patientId, visitId, agent, kind, from, to and conversationId
are strictly validated (date span <=366 days). Every view audits filter names and
returned count without filter values. Admin or audit-read only; other staff denied.
AC5: Derived agent_conversations index is updated atomically with every message;
missing index is rebuilt on readiness from permanent messages and consultation audit.

Clarify: patient and visit are identifiers, not owner data. Legacy unknown context
remains null. Request is pending, response/validation success, error failure;
validation with errors remains pending until correction or terminal error.
