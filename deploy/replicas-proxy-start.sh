#!/bin/sh
set -eu

# Keep HA-04's TLS, headers, connection settings and affinity policy. The managed stack supplies
# its pool as an include so an operator can withdraw a replica without restarting the TLS listener.
awk '
  /^upstream vet_replicas \{/ {
    print "include /var/lib/vet-routing/active.conf;"
    pool = 1
    next
  }
  pool && /^}/ { pool = 0; next }
  pool { next }
  $0 == "        proxy_next_upstream error timeout;" { sub(/timeout;/, "timeout http_503;") }
  $0 == "        proxy_next_upstream_tries 2;" { sub(/2;/, "3;") }
  { print }
' /etc/nginx/vet/replicas-proxy.conf > /etc/nginx/conf.d/default.conf

if [ ! -s /var/lib/vet-routing/active.conf ]; then
    sh /etc/nginx/vet/replicas-routing.sh init app1 app2
fi
exec /docker-entrypoint.sh nginx -g 'daemon off;'
