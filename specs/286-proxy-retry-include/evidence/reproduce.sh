#!/bin/sh
# #286 reproduction on r23/plan (a8b3a3e): the start script's own awk program, run in nginx:stable-alpine.
set -u
cd "$1"; S="$2"
sed -n '/^awk/,/^'"'"' /p' deploy/replicas-proxy-start.sh | sed 's#/etc/nginx/vet/replicas-proxy.conf > /etc/nginx/conf.d/default.conf#"$1"#' > "$S/awk.sh"
sed 's/^        /\t\t/' deploy/replicas-proxy.conf > "$S/tabs.conf"
sed 's/^        /  /' deploy/replicas-proxy.conf > "$S/two-spaces.conf"
sed 's/$/\r/' deploy/replicas-proxy.conf > "$S/crlf.conf"
cp deploy/replicas-proxy.conf "$S/shipped.conf"
sed 's/^upstream vet_replicas {/  upstream vet_replicas {/' deploy/replicas-proxy.conf > "$S/pool-indent.conf"
for f in shipped tabs two-spaces crlf pool-indent; do
  echo "== base: $f"
  docker run --rm -v "$S":/in:ro -v "$S":/etc/nginx/vet-tls:ro -v "$PWD/deploy/replicas-routing.sh":/etc/nginx/vet/replicas-routing.sh:ro \
    -v "$PWD/deploy/replicas-control.conf":/etc/nginx/conf.d/replicas-control.conf:ro nginx:stable-alpine sh -c "
      mkdir -p /var/lib/vet-routing; sh /in/awk.sh /in/$f.conf > /etc/nginx/conf.d/default.conf; echo render_exit=\$?
      echo pool_includes=\$(grep -c '^include /var/lib/vet-routing/active.conf;' /etc/nginx/conf.d/default.conf)
      grep -E '^[[:space:]]+proxy_next_upstream' /etc/nginx/conf.d/default.conf | tr -d '\r' | sed 's/^[[:space:]]*/effective: /'
      sh /etc/nginx/vet/replicas-routing.sh init app1 app2; nginx -t 2>&1 | tail -1"
done
