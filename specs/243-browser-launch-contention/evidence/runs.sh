#!/usr/bin/env bash
# #243 AC4: N consecutive full `npm run test:browser` runs. Stops at the first failure and keeps its full log.
# Usage: QA_CHROME=/path/to/chrome bash specs/243-browser-launch-contention/evidence/runs.sh [runs=20] [out=runs.log]
set -u
runs=${1:-20}
dir=$(cd "$(dirname "$0")" && pwd)
out=${2:-$dir/runs.log}
: "${QA_CHROME:?Set QA_CHROME to Chromium or Chrome}"
cd "$dir/../../.."
leftover() { pgrep -f -- '--user-data-dir=.*vet-chrome-' | wc -l | tr -d ' '; }
{
  echo "# #243 consecutive full browser-suite runs"
  echo "command: npm run test:browser  ($(node -p "require('./package.json').scripts['test:browser']"))"
  echo "commit: $(git rev-parse HEAD)$(git diff --quiet HEAD -- test package.json || echo ' (+ uncommitted test changes)')"
  echo "machine: $(sysctl -n hw.model) $(sysctl -n machdep.cpu.brand_string), $(sysctl -n hw.ncpu) CPUs, $(( $(sysctl -n hw.memsize) / 1073741824 )) GiB, $(sw_vers -productName) $(sw_vers -productVersion) ($(sw_vers -buildVersion)) $(uname -m)"
  echo "node: $(node -v); chrome: $("$QA_CHROME" --version); default runner concurrency: $(node -p 'require("os").availableParallelism() - 1') files"
  echo "started: $(date -u +%FT%TZ); runs requested: $runs; chrome processes left before: $(leftover)"
  echo
  printf '%-4s %-20s %-22s %-5s %-6s %-5s %-5s %-12s %-6s %s\n' run start_utc load_1_5_15 exit tests pass fail duration_ms wall_s chrome_left_after
} > "$out"
passed=0
for i in $(seq 1 "$runs"); do
  log=$(mktemp)
  load=$(sysctl -n vm.loadavg | tr -d '{}' | xargs | tr ' ' '/')
  start=$(date -u +%FT%TZ); t0=$(date +%s)
  npm run test:browser > "$log" 2>&1; code=$?
  wall=$(( $(date +%s) - t0 ))
  get() { grep -E "^ℹ $1 [0-9.]+$" "$log" | tail -1 | awk '{printf "%d", $3}'; }
  printf '%-4s %-20s %-22s %-5s %-6s %-5s %-5s %-12s %-6s %s\n' "$i" "$start" "$load" "$code" "$(get tests)" "$(get pass)" "$(get fail)" "$(get duration_ms)" "$wall" "$(leftover)" >> "$out"
  if [ "$code" -ne 0 ] || [ "$(get fail)" != "0" ]; then cp "$log" "$dir/first-failure-run-$i.log"; rm -f "$log"; break; fi
  rm -f "$log"; passed=$((passed + 1))
done
echo >> "$out"
echo "result: $passed of $runs consecutive runs passed with 0 failures; finished $(date -u +%FT%TZ)" >> "$out"
cat "$out"
[ "$passed" -eq "$runs" ]
