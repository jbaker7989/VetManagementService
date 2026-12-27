#!/bin/sh
set -eu

action=$1
shift
case "$action" in init|reload) ;; *) exit 2 ;; esac
[ "$#" -ge 1 ] && [ "$#" -le 3 ] || exit 2
for replica in "$@"; do
    case "$replica" in app1|app2|app3) ;; *) exit 2 ;; esac
done

state=/var/lib/vet-routing
next=$(mktemp "$state/next.XXXXXX")
trap 'rm -f "$next"' EXIT
{
    printf 'map $request_id $vet_pool { default "%s"; }\n' "$*"
    printf '%s\n' 'upstream vet_replicas {' '    zone vet_replicas 64k;' '    hash $vet_affinity consistent;'
    for replica in "$@"; do
        printf '    server %s:3000 resolve max_fails=1 fail_timeout=2s;\n' "$replica"
    done
    printf '}\n'
} > "$next"

if [ "$action" = init ]; then
    mv "$next" "$state/active.conf"
    exit
fi

cp "$state/active.conf" "$state/previous"
mv "$next" "$state/active.conf"
if ! nginx -t -q; then
    mv "$state/previous" "$state/active.conf"
    exit 1
fi

workers=$(ps -o pid,args | awk '/[n]ginx: worker process$/ {print $1}')
if ! nginx -s reload; then
    mv "$state/previous" "$state/active.conf"
    exit 1
fi
rm -f "$state/previous"

# Old workers finish responses after reload. Wait until each has closed its listening sockets
# before signaling the detached app. Active upstreams and downstream streams may still finish.
for attempt in $(seq 1 100); do
    listening=$(ps -o pid,args | awk -v old="$workers" '
      BEGIN { n = split(old, pids); for (i = 1; i <= n; i++) previous[pids[i]] = 1 }
      $1 in previous && /[n]ginx: worker process$/ { print $1 }
    ')
    [ -n "$listening" ] || exit 0
    sleep 0.05
done
printf '%s\n' 'Previous nginx workers did not stop accepting requests' >&2
exit 1
