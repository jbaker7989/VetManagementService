cd "$(dirname "$0")"
for combo in "0 300" "200 300" "300 0" "100 0"; do set -- $combo
  for i in 1 2 3; do L=$(mktemp); LOG=$L ASYNC_MS=$1 SYNC_MS=$2 KILL_MS=100 node parent.mjs 2>/dev/null; sleep 1; echo "async=$1 sync=$2: $(tr '\n' ';' < $L)"; rm -f $L; done
done
