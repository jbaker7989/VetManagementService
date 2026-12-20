# Analyze

Shared API is independent of #44 routing and #46 recommendation validation. section.text is the
catalog text; the calculator checks the supplied quote belongs to it when calculating. Strengths
must not be taken from dosing tables or other section blocks. Combination specifications are unsafe
for a single target mg and are refused. No implementation in UI or prescription records is required.
Risk: the catalog is prose, not a machine dose database; conservative refusals are intentional.
