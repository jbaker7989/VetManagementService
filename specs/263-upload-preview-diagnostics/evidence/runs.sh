#!/usr/bin/env bash
# #263 T8: repeat the late-upload fixture alone, then the full browser suite, and tabulate the fixture's diagnostics.
# Usage: QA_CHROME=/path/to/chrome bash specs/263-upload-preview-diagnostics/evidence/runs.sh [focused=30] [full=5]
set -u
focused=${1:-30}; full=${2:-5}
dir=$(cd "$(dirname "$0")" && pwd); out="$dir/runs.log"
: "${QA_CHROME:?Set QA_CHROME to Chromium or Chrome}"
cd "$dir/../../.."
summarize() { # one row from a tap log: result, then the late-upload report's key timings
  node -e '
    const fs = require("fs"); const log = fs.readFileSync(process.argv[1], "utf8");
    const late = /^\s*(ok|not ok) \d+ - a late upload preview/m.exec(log)?.[1] ?? "missing";
    const last = (re) => [...log.matchAll(re)].at(-1)?.[1] ?? "?"; const fail = last(/^# fail (\d+)/gm); const tests = last(/^# tests (\d+)/gm);
    const line = log.split("\n").map((l) => l.trim()).find((l) => l.startsWith("# 263 upload diagnostics "));
    if (!line) { console.log([late, tests, fail, "no report"].join("\t")); process.exit(0); }
    const r = JSON.parse(line.slice("# 263 upload diagnostics ".length).replace(/\\#/g, "#"));
    const ev = (p) => r.pageEvents?.find((e) => e.phase === p);
    const h = (p) => r.harnessPhases?.find((x) => x.phase === p);
    console.log([late, tests, fail, r.outcome, r.virtualNowMs, r.realElapsedMs, h("virtual-time.run")?.status, ev("file.read.start")?.atMs, ev("file.read.finish")?.durationMs,
      `${ev("session.acquire.finish")?.durationMs ?? ev("session.acquire.error")?.status ?? "-"}${ev("session.acquire.start")?.joined ? "(joined)" : ""}`, ev("upload.response")?.durationMs, ev("upload.stream.finish")?.durationMs, (r.pageEvents ?? []).length, JSON.stringify((r.pagePending ?? []).map((p) => p.phase)), JSON.stringify(r.inFlight)].join("\t"));
  ' "$1"
}
{
  echo "# #263 late-upload fixture diagnostics; commit $(git rev-parse --short HEAD)$(git diff --quiet HEAD || echo ' + uncommitted'); $(date -u +%FT%TZ)"
  echo "# machine: $(sysctl -n hw.model) $(sysctl -n hw.ncpu) CPUs; node $(node -v); $("$QA_CHROME" --version | sed "s/ *$//")"
  echo "# columns: kind run load late_upload tests fail outcome virtualNowMs realElapsedMs vt_run file_read_startAt file_read_ms session_ms request_ms stream_ms events pagePending inFlight"
} > "$out"
for i in $(seq 1 "$focused"); do
  log=$(mktemp); load=$(sysctl -n vm.loadavg | awk '{print $2}')
  node --test --test-reporter=tap --test-global-setup=test/browser/global-setup.js --test-name-pattern="late upload" test/browser/network.browser.test.js > "$log" 2>&1
  printf 'focused\t%s\t%s\t%s\n' "$i" "$load" "$(summarize "$log")" >> "$out"; rm -f "$log"
done
for i in $(seq 1 "$full"); do
  log=$(mktemp); load=$(sysctl -n vm.loadavg | awk '{print $2}')
  node --test --test-reporter=tap --test-global-setup=test/browser/global-setup.js test/browser/*.browser.test.js > "$log" 2>&1
  printf 'full\t%s\t%s\t%s\n' "$i" "$load" "$(summarize "$log")" >> "$out"
  [ "$(grep -E '^# fail ' "$log" | tail -1)" = "# fail 0" ] || cp "$log" "$dir/full-failure-run-$i.log"; rm -f "$log"
done
cat "$out"
