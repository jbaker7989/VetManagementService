#!/bin/sh
# usage: stress.sh <rounds> <parallel> <logdir>; runs the #236 integration file under parallel load, counts failing runs.
rounds=$1; par=$2; dir=$3; fails=0; total=0
for r in $(seq 1 $rounds); do
  for p in $(seq 1 $par); do (node --test test/pg-configured-metrics-integration.test.js > $dir/run-$r-$p.log 2>&1; echo $? > $dir/run-$r-$p.code) & done
  wait
  for p in $(seq 1 $par); do total=$((total+1)); [ "$(cat $dir/run-$r-$p.code)" = 0 ] || fails=$((fails+1)); done
done
echo "runs=$total failed=$fails"
grep -l "terminating connection" $dir/*.log 2>/dev/null | wc -l | xargs echo "logs with 'terminating connection':"
