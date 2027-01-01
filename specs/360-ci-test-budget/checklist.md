# Acceptance checklist

- [x] The job cap is finite and comes from measured PostgreSQL CI duration.
- [x] Both long-running checks log the timed-out command and fail when their deadline expires. Ordinary test exit statuses remain visible.
- [x] CI retains PostgreSQL 16, TLS setup, the storage completeness guard, and previous-release compatibility.
- [x] Unit, integration, and command end-to-end checks fail on the original workflow and pass with the fix.
- [x] Full local PostgreSQL verification completed with all required tests executed.
- [ ] A hosted test job passed on the final fix PR head.
- [ ] A hosted test job passed on a fresh PR #357 head with zero required skips.
