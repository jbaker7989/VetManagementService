# Claim discovery requirements checklist

- [x] CHK01 (AC1, AC2) The backlog boundary and first eligible row are observable.
- [x] CHK02 (AC1, AC5) Page size, cursor validation, empty/short pages, order and writer release are specified.
- [x] CHK03 (AC3, AC5) Both real adapters use independent workers and a deterministic barrier. A committed owner change and expired running lease have explicit assertions.
- [x] CHK04 (AC4, AC5) Authenticated close, worker entry and staff queue are exercised with a fixed clock. Draft, attempt and untouched backlog assertions are specified.
- [x] CHK05 (AC5) The #261 paging, switch admission and lease recovery suites are included. The existing sequence, schema and job states support existing rows.
