# Federal Register fixtures (#99)

Fetched 2026-12-22 from the public Federal Register API and each document's
`full_text_xml_url`. Federal government source text; no clinic data.

- `page-1.json`: metadata trimmed to the two real documents 2024-24106 and
  2026-13716, with count/pagination reduced to this local subset.
- `2024-24106.xml`: real single NADA 141-389 helium withdrawal.
- `2026-13716.xml`: real approval and withdrawal sections (including tables).
  Six withdrawn applications; approved application references remain present
  to prove the parser does not withdraw them.
- `review-cases.json`, `2024-03765.xml`: real metadata and trimmed withdrawal
  section with plural “Withdrawals of Approval”; four applications.
- `2026-07500.xml`: real metadata and trimmed approvals section from a rule whose
  title says withdrawal but body has no withdrawal section. Retain for review,
  never infer withdrawal from the approvals table.
- `empty.json`: real API zero-hit response for the safety-communication query,
  including the actual omitted results/pagination fields.

Document JSON: `https://www.federalregister.gov/api/v1/documents/<number>.json`.
The XML URLs remain in each metadata record. Tests use these files only. The
two normalized safety/recall records in the unit test are explicitly synthetic;
they are not represented as real FDA safety or recall documents.
