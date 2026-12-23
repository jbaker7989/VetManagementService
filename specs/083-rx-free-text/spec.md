# #83: Verify Rx free text

Free-text cautions, questions and noApprovedOptionReason must not introduce
unverified drugs or doses beside verified recommendations.

- AC1: Each free-text dose matching the round 4 expression is a response error,
  causing the existing single retry, then unverifiable (HTTP 422). Only a label
  caution verified against its own species subsection or notices[].summary is
  exempt from the dose check (K1). The name and length checks still apply.
- AC2: Whole-word, case-insensitive catalog names and active ingredients and the
  reviewed extra-label names may appear only if represented by accepted options.
  Rejected options confer no permission. No fuzzy matching or word fragments.
  Only cautions of accepted options are checked for drugs/doses, because rejected
  options and their cautions are not displayed. Oversized caution errors remain
  response errors even on an otherwise rejected option.
- AC3: At most 300 characters per text, five questions and five cautions per
  option. Exceeding these is an error, never silent truncation.
- AC4: Repeated accepted CFR citations are dropped with reason `duplicate citation`
  and counted by code in rejectedCount.

## Reviewed extra-label list and provenance

Keep the list to these three names explicitly selected in the supplied, reviewed
round 4 plan (2026-12-22), section 1 and dispatch instructions:

| Name | Source of inclusion |
| --- | --- |
| gabapentin | GitHub issue #83's concrete defect example and round 4 section 1/K4 |
| trazodone | Round 4 dispatch's explicit short-list examples |
| amantadine | Round 4 dispatch's explicit short-list examples |

Issue: https://github.com/jbaker7989/VetManagementService/issues/83 (see `gh issue view 83`).
Plan: /Users/jbaker/Development/VetManagementSystem/vet-multi-agent/docs/product/02-planning-and-alignment/plan-dev-round-4.md.
These names are detection entries, not clinical guidance or a complete drug list.
No doses, synonyms or additional drugs are inferred from medical knowledge.

## Reviewed name-detection exclusions

The follow-up review dispatch for #83 authorizes exactly these two exclusions
in agent-home/rx/name-detection-exclusions.json:

| Name | Justification and source |
| --- | --- |
| glucose | Review's concrete example, `Monitor blood glucose.`, describes routine monitoring rather than an alternative drug; the bundled `Glucose and glycine` title otherwise introduces a false positive. |
| syrup | A generic formulation word; the bundled `Lincomycin tablets and syrup` title yields this standalone token, which does not identify a drug. The review explicitly requests excluding it. |

Filter exact normalized entries from the name-detection index only; catalog
lookup, recommendations, and longer drug names remain intact. Keep iron, zinc,
and copper detected: no exclusion is needed for this task and none is inferred.
Insulin and the three extra-label entries remain detected and rejected when not
among accepted options.

## Clarify / checklist / analyze

The current catalog lacks enumeration. Coordinator authorization msg_4129fd4dc5a3
permits a small additive read-only names() API in lib/rx/drugCatalog.js, including
withdrawn sections, returning copied/frozen name and ingredient metadata.
Catalog titles sometimes include formulations and combinations; deterministically
strip formulation suffixes and split explicit combination separators to recognize
ingredient names without treating arbitrary words as drugs. Explicit
activeIngredients (or existing ingredients metadata) take precedence where supplied.
No new route, environment variable, model call, or persisted-data migration.
Unit, real SQLite integration, and HTTP end-to-end coverage map to all ACs.
