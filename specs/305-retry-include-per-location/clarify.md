# Clarifications for #305

- Count the managed retry include directly inside each location. A server-level include or an include in a nested non-location block or a location that never proxies to `vet_replicas` is refused. A nested location has its own policy count.
- A `proxy_pass` to the literal `vet_replicas` HTTP authority belongs to its nearest containing location, including a pass inside `if`. A URI suffix still targets the same authority. Other upstreams and variable authorities fall outside this check.
- The renderer checks the mounted base file and uses the canonical managed include path. The control listener is mounted separately and its shipped policy is verified with `nginx -T`.
