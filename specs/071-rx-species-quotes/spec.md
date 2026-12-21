# #71: Species-scoped and complete label quotes

Issue: https://github.com/jbaker7989/VetManagementService/issues/71
Binding plan: plan-dev-round-1.md, section 1 and shared contracts K1–K6.

As a veterinarian, I want a verified Rx option to quote the labeled amount for
my patient's species, and to quote it in full, so that a wrong-species or cut-off
dose is never shown to me as verified.

Acceptance criteria (from the issue):

1. Split each catalog section, at import time or in code, into per-species
   Conditions of use subsections, each with its Amount, Indications and Limitations
   clauses. Sections that list several species in one paragraph map that paragraph
   to each species named.
2. labelAmountQuote must equal the complete Amount clause of the requested
   species' subsection (whitespace-normalised), or one complete sentence of it.
   A fragment shorter than a sentence is rejected.
3. indicationsQuote must come from the same species' subsection.
4. Sections whose species structure cannot be determined reject quoting with
   species subsection not found, and the vet sees verify manually.
5. Tests cover the firocoxib horse-for-dog case, the carprofen fragments 2,
   once daily and 2 mg per pound, a single-species section, a multi-species
   shared paragraph, and an unparseable section.
6. The Rx eval (#49) includes a cross-species-quote case (owned by #49).

Also enforce same-subsection label cautions. Edge cases: hyphen/em dash,
numeric/Roman numbering, multi-sentence Amount, reserved subsections, synonyms
(puppies, foals), ambiguous or nested species structures and decimal punctuation.
