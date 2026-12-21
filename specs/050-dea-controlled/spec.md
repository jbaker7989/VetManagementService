# #50: Flag and block DEA-controlled drugs

Issue: https://github.com/jbaker7989/VetManagementService/issues/50

As a practice owner, I need controlled drugs visible for clinical review but
blocked from prescription creation until MA-09 provides DEA records.

1. Import 21 CFR 1308.11–15 into schedule names and annotate every catalog
   section with deaSchedule II, III, IV, V or null. Match whole ingredient names,
   never incidental mentions in label prose. Keep reviewed name overrides.
2. Fail before publication if any required known controlled ingredient cannot
   be classified with its expected schedule.
3. Show a controlled substance badge and disabled Prescribe this with the MA-09
   explanation. Keep validated options available.
4. Refuse scheduled fdaReference entries in prescriptionProblem and the actual
   store mutation with the identical K2 message. Ignore caller schedule claims.
5. Preserve legacy records and allow unrelated visit edits.

State-specific schedules and MA-09 record support are outside this story.
