# #102: FDA catalog age

Measure UTC calendar days from manifest sources.ecfr.asOf using injected now().
Warn strictly after 190 days; block strictly after 365 days. Configurable positive
whole-number RX_CATALOG_WARN_DAYS / RX_CATALOG_BLOCK_DAYS must satisfy warn < block.
Every consultation result exposes version, asOf, ageDays, stale. Stale successful
answers and cards show the exact administrator warning. Validation message JSON
records stale. Blocked HTTP consultations return audited 409 before model/A2A work.
Status explains blocking; health/readiness expose age without becoming unavailable.
Startup logs stale warning. Both smoke modes fail blocked age and warn stale age.

AC1 boundaries; AC2 blocked/no-model/no-A2A/audit; AC3 startup config; AC4 response,
validation and card warning; AC5 status/health/smoke visibility.
