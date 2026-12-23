# #103: Catalog changes affecting active prescriptions

AC1: Each running catalog version with a matching K2 diff is processed once. Affected
CFRs are withdrawn, removed, or changed in text/species/prescriptionOnly. Direct
normalised fdaReference matches take priority; exact case-insensitive catalog/trade
name matches are possible. No fuzzy matching. Deceased patients are excluded;
open visits or prescriptions within RX_ACTIVE_PRESCRIPTION_DAYS (default 180) count.
AC2: Flags, catalogFlagsVersion and one catalog.flagged audit event per flag commit
atomically. Flags and acknowledgements are append-only. Prescription records remain
byte-for-byte unchanged. Each vet may acknowledge once; the second attempt is 409.
AC3: Staff GET /api/catalog-flags?mine=1 uses chat permission; machines are refused.
Mine resolves actor.id through roster.staffId and compares the recorded prescriber
name with roster.name after normalising case/whitespace. No link means empty mine.
Only canConsultRx actors can acknowledge. Full clinic view is available to vets.
AC4: The panel lists patient, visit, drug, change, date, possible confidence, visit
link and acknowledgement. Prescription badges link to the corresponding diff entry.

Clarify: coordinator approved K2 catalogVersion and previousCatalogVersion fields.
Missing/mismatched diff versions skip processing, log once, and do not mark checked.
PrescribedBy remains the medication's recorded roster name. Missing prescription
dates on closed visits do not establish recency. Withdrawal takes priority over
removal, which takes priority over label changes, producing one flag per affected CFR and medication. An ambiguous exact name may
produce multiple possible CFR flags; none is silently selected or omitted.

Review follow-up: K2 may include `removedDrugs: [{ cfr, name }]`, using names from
before removal. Add these exact case-insensitive names to the possible-match index;
reference matching still takes priority. The optional field is validated when
present. Older diffs without it remain valid: absent catalog names cannot establish
a name-only match, while removed CFR references still match normally.
