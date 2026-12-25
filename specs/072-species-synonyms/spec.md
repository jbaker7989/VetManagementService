# #72: Species synonyms

Issue: https://github.com/jbaker7989/VetManagementService/issues/72
Binding plan: docs/product/02-planning-and-alignment/plan-dev-round-6.md, K1–K5.

As a veterinarian, I want Ask Rx to recognize the patient's recorded species
synonyms so approved options are not silently discarded.

Acceptance criteria:
1. Canonicalize patient species using the catalog vocabulary before building the
   Rx request, calling a model, and validating the response.
2. Unknown or ambiguous species return HTTP 422 with
   `species not recognized; update the patient's species`, without a model call
   or agent-message append.
3. Validation compares canonical patient, response and option species, preserving
   catalog/species-subsection checks and rejecting unknown/ambiguous forms.
4. The proposal check accepts synonyms for a catalog-approved species and refuses
   unknown, ambiguous or wrong-species records.
5. Cover dog, Dog, canine, Dogs, puppy, Labrador retriever dog, kitten, feline,
   dog/cat, dragon, Bovine and equine; canine succeeds through the normal HTTP
   consultation route with a fake model and a verified option.

Clarify: accept breed text only when the catalog vocabulary identifies exactly
one species; do not infer a species from a bare breed. Canonicalization is Rx-only
and never rewrites the patient record. Food-animal detection stays unchanged.

Review follow-up: livestock sex, age and production terms (bull, kid, layer,
boar, sow, gilt, steer, heifer, pullet, poult, broiler, mare, stallion, foal,
calf, lamb, ewe and their listed plurals) count only as the whole trimmed
species value. Ignore them within longer values: Pit bull and Bull Terrier
must be unrecognized and refused before a model call; Bull Terrier dog remains
dog. Keep the catalog parser vocabulary unchanged.
