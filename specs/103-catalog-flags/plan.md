# Plan

Keep pure detection/config in lib/catalogFlags.js. Add append-only SQLite tables
and transaction handle methods. Store methods combine detection, flag insertion,
audit insertion and version marker inside one authority write; acknowledgements
insert their row and audit event in one write. Never invoke clinical mutation or
projection paths. Read flags joins current patient/visit display values only.

After clinic binding/storage readiness, startup loads the sibling K2 diff and raw
catalog (including tradeName/tradeNames when present). Inject inputs and clock
for fixture tests. API storage checks await startup processing; failed processing
keeps protected requests unavailable and can be retried. Vet identity uses the
trusted roster. Use existing disclosure auditing and pagination for GET.

Build the UI in app.js with escaped data, progressive staff loading, a clinic toggle,
links to patient/visit/prescription entries and persistent badges after acknowledgement.
Checklist/analyze: AC1 unit detection/config, AC2 real SQLite persistence/byte identity/
append-only/rollback, AC3 real OIDC HTTP integration, AC4 Chrome end-to-end.
No #99 importer/diff implementation changes; fixture K2 diffs only.

Implementation refinement: `start()` launches background processing, while readiness
and API entry points await the same promise. Merely constructing an Express app has
no startup I/O; this prevents store-close races in construction-only tests. A checked
version returns before reading detection inputs. Malformed matching diffs fail closed.
The current diff's fields are displayed inline in each corresponding flag entry;
badges link to these entries and reveal the clinic list when needed. Historical
flags retain their version, CFR and change even when a newer sibling diff replaces
full field details. No archive of catalog diffs is introduced by this story.

Review follow-up: index optional K2 removedDrugs beside current catalog names.
Validate that the field is an array of objects with non-empty string cfr/name.
Use the existing affected-CFR filter so names alone cannot create changes. Retain
reference priority, possible confidence and compatibility with absent removedDrugs.
