# Production checklist
- [x] Requirements traced from #30 and supplied plan to spec/plan/tasks and tests.
- [x] Unit, HTTP integration and browser tests added, initial expected failures recorded.
- [x] No tenant selector, PII-bearing capability response, new clinical datastore access or client logging.
- [x] Audit read/export handlers unchanged; permissions and self/denial auditing remain authoritative.
- [x] Escaped row columns and complete projected details; errors use textContent; export uses Blob link.
- [x] Closed and open visit entry points included; capability lookup fails closed.
- [x] Filter reset, cursor paging, empty results, errors and stale response protection covered.
- [x] Full suites and final acceptance evidence recorded in converge.md.
