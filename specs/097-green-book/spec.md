# #97: Green Book import and eCFR cross-check

Issue: https://github.com/jbaker7989/VetManagementService/issues/97
Binding plan: round 3 section 3 and shared contract K1.

As a veterinarian, I want application numbers and source disagreements reported
without substituting Green Book data for the CFR label validation reference.

Acceptance criteria:

1. Document the public FDA download spike, cadence, fields and terms.
2. Import application identity, type, name, ingredients, sponsor, species, status
   and optional CFR; reject failed downloads, unknown headers and counts below
   80% of the preceding manifest count before publishing anything.
3. Match by explicit CFR first, otherwise exact ingredient plus sponsor labeler
   code from 510.600; never use fuzzy names. Retain all unmatched rows.
4. Report status conflicts and newly approved one-source rows as K1
   sourceDisagreements; report historical unmatched rows in crossCheck only.
5. Publish application numbers, importer counts, SHA256 source provenance and
   match rate; get_approved_drug returns applications while CFR remains required.

Clarification (coordinator msg_73d1616ac99a): Animal Drugs @ FDA is unreachable
from this machine, confirmed with curl and Chrome by the coordinator. No real
edition is available. Use explicitly synthetic CSV fixtures and a documented,
strict expected header map. The source is disabled unless --green-book or
GREEN_BOOK_SOURCE is supplied. Disabled builds publish sourceDisagreements: [],
importers.greenBook {status: disabled, reason: source not verified (#97)},
sources.greenBook.status: disabled, and applications: []. The real-edition
fixture, verified source columns/terms and production enablement remain pending.

Scope clarification (msg_4ed5848516af): authorize only the NADA note in
agent-home/agents/rx-recommendation/brain.md and the get_approved_drug description
in lib/tools.js, whose actual paths differ from the plan.
