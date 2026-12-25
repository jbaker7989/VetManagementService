# #82 Per-user rate limits behind the proxy

Issue: https://github.com/jbaker7989/VetManagementService/issues/82
Binding contract: round 6 K2; K1/K3/K4/K5 unchanged.

- AC1: TRUST_PROXY is the only source of Express proxy trust. Unset or blank means false; accept decimal hops 1–5, loopback, or comma-separated IPv4/IPv6 CIDRs. Reject other values before serving requests.
- AC2: Every deploy nginx config forwards X-Forwarded-For using $proxy_add_x_forwarded_for and X-Real-IP using $remote_addr.
- AC3: Chat/upload buckets use actor:<id> for authenticated staff, client:<id> for authenticated machine clients, and ip:<req.ip> for anonymous callers. Ask Rx retains its actor bucket.
- AC4: Trusted proxy resolution supplies req.ip to existing audit calls; an untrusted forwarded header cannot change the anonymous bucket or audit IP.

Clarify (review correction): empty or whitespace-only values mean unset; any `/0` CIDR is refused with a trust-all error, including within a comma list. CIDRs require an explicit prefix, including for single-address subnets. Trust configuration is an operator declaration of topology, not a request field.
