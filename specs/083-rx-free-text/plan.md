# Plan

Build K4 in lib/rx/drugNames.js from the complete catalog names() snapshot and a
three-entry JSON list. Match escaped literal names with Unicode word boundaries.
Share deterministic title/ingredient aliases between the index and permission
checks; accepted section metadata, never model names, establishes permissions.

Keep option catalog verification first. Deduplicate canonical accepted citations.
Then validate only accepted options' cautions against the final accepted-name set,
plus questions and reason. All new free-text failures return errors and a null
recommendation so existing agent retry and HTTP 422 behavior applies. Preserve
ordinary option-level rejection behavior for existing citation/quote failures.
Verify label cautions using species subsection text or the same drug's notice
summary (K1); only this trusted text receives the dose exemption.
Collect cautions after verification and deduplication; preserve too_big errors
from the option schema regardless of acceptance. Remove exactly the reviewed
glucose/syrup detection entries through a separate JSON exclusion list, without
altering catalog lookup. Test rejected-option independence and generic monitoring
at unit, real SQLite agent integration, and normal HTTP entry points.

Add a brain paragraph describing the rules. Use new tests first; record the red
run before implementation, focused green run, full npm test, general eval replay,
and Rx eval replay. Do not regenerate recordings if prompt changes break replay;
ask the coordinator. No UI changes, browser suite not required.
