#!/bin/zsh
# usage: stress.sh <runs> ; runs the export integration file alongside other PostgreSQL files under CPU load
cd "${0:A:h}/../../.."
: "${VET_PG_TEST_URL:?set VET_PG_TEST_URL}"
for i in $(seq 1 8); do node -e 'const e=Date.now()+600000; while(Date.now()<e){}' & done
fail=0
for r in $(seq 1 $1); do
  out=$(node --test test/export-authority-integration.test.js test/export-authority-integration.test.js test/ha02-health-clock-e2e.test.js test/snapshots-archive-db-e2e.test.js test/archive-reader-integration.test.js test/bulk-upload-diff-integration.test.js 2>&1)
  if echo "$out" | grep -q "^ℹ fail 0"; then :; else fail=$((fail+1)); echo "run $r FAIL"; echo "$out" | grep -E "^✖|terminating" | head -5; fi
done
kill $(jobs -p) 2>/dev/null
echo "runs=$1 failed_runs=$fail"
