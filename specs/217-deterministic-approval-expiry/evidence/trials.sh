#!/usr/bin/env bash
# #217 AC3 trial runner. Runs one `node --test` process per trial, consecutively, while <busy> CPU busy loops run.
# Each trial is a fresh process, and every test makes its own temp directory or PostgreSQL schema, so no trial
# shares fixtures with another. Keeps going after a failure and saves the first failure's sanitized output.
# Exits 0 only when every trial passed; 1 when any trial failed.
# usage: trials.sh <label> <count> <busy> <node --test arguments...>
# e.g.   trials.sh sqlite 200 10 --test-concurrency=8 --test-name-pattern='\(SQLite\)' test/durable-state-integration.test.js test/durable-state-expiry-e2e.test.js
set -u
label=$1 count=$2 busy=$3; shift 3
out=$(cd "$(dirname "$0")" && pwd)
sanitize() { if [ -n "${VET_PG_TEST_URL:-}" ]; then sed -e "s#${VET_PG_TEST_URL}#<pg-url>#g" -e "s#${HOME}#~#g"; else sed -e "s#${HOME}#~#g"; fi; }
pids=()
for _ in $(seq 1 "$busy"); do node -e 'for (;;) {}' & pids+=($!); done
trap 'kill "${pids[@]}" 2>/dev/null' EXIT
pass=0 fail=0 first=""
start=$(date +%s)
for i in $(seq 1 "$count"); do
  log=$(mktemp)
  if node --test "$@" >"$log" 2>&1 && grep -q '^ℹ fail 0' "$log" && ! grep -q '^ℹ pass 0' "$log"; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    if [ -z "$first" ]; then first=$i; sanitize <"$log" >"$out/first-failure-$label.log"; fi
  fi
  if [ "$i" = 1 ]; then
    printf "per-trial counts: "
    grep -E "^ℹ (tests|pass|fail|skipped)" "$log" | paste -sd " " -
  fi
  rm -f "$log"
done
echo "label=$label trials=$count pass=$pass fail=$fail first_failure=${first:-none} busy_loops=$busy seconds=$(( $(date +%s) - start ))"
[ "$fail" -eq 0 ]
