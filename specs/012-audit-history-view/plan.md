# Plan
Use existing get registration and auditPermission for a no-store /api/me staff capability response. Leave audit routes unchanged. Load capabilities before rendering patient entry points; fail closed. Build a hidden accessible history panel with filters, snapshot cursor paging, escaped cells/details and Blob downloads. Guard stale async responses with a generation counter. Reuse fetch headers and error conventions. Pure query and row helpers are unit tested.

## Analyze / checklist
No new clinical reads or logging; no tenant selectors; no route authorization changes. All rendered event fields escapeHtml. Read/export permissions remain server enforced. Filter changes reset cursors; old responses cannot replace current results. Full tests, browser and Docker are completion gates.
