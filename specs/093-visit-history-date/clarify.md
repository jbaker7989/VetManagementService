# Clarify #93

- The patient list loads `GET /api/patients` for patients and `GET /api/visits` for visit timestamps. Check the join and date fields at those existing endpoints.
- Apply nullish precedence before validation. A missing or invalid selected timestamp displays the ID.
- Use the browser's local date and locale. The browser test computes its expected date in the browser.
