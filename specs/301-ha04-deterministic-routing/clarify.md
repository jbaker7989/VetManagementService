# Clarifications

- Replica A is the owner of the single issued session. Its role is assigned from nginx's actual route before the first model turn. Replica B is the other server. Both are running and independently healthy during selection.
- Record nginx's upstream address through a fixture-only response header. A failed status or a trace containing multiple attempts cannot identify a healthy session home.
- The shipped proxy hashes the explicit `X-Vet-Session` header and falls back to its request ID when the header is absent. A cookie does not participate in this policy. The fixture rejects empty and malformed issued IDs before it probes nginx.
