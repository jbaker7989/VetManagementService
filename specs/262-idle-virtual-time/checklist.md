# #262 checklist

- [x] Every AC maps to at least one new test at a required level (see `converge.md`). AC5 belongs to Codex.
- [x] Red was run on unchanged runner behaviour and failed for the expected reasons. The evidence is retained.
- [x] No retry was added. Budget (15000 ms) and limit (30000 ms) are unchanged.
- [x] A page without `done` behaves as before (budget only), covered by unit and integration tests.
- [x] Genuinely pending requests still hold the page (unit and integration).
- [x] Cleanup is awaited and bounded. No Chrome process or profile is left after a crash or abort (integration).
- [x] Synthetic data only. No paid provider calls and no staging changes.
- [x] `lib/`, `public/` and `server.js` are untouched, and the coordinator plan is untouched.
- [x] The #264 overlap is isolated to fixture commits, with the diff command in `converge.md`.
