# speckit.checklist

- [x] AC1 · Legacy and bridge both verify the pre-activation chain. A denied hop leaves its audit and head unchanged.
- [x] AC1 · A legacy login with CONNECT and a still-open legacy session independently block activation. Legacy app and archive logins cannot reconnect afterward.
- [x] AC2 · Verify both process orders and archive projections for the depth-1 request, depth-2 child and linked response against the same ledger. Verify the chain head and validation of tampered copies.
- [x] AC3 · Confirm the released migration checksum prefix, replay, fresh schema agreement, canonical legacy hash, cross-clinic rejection and compatible rollback.
- [x] AC4 · Invoke the production activation command and exercise an authenticated visit close, real worker handoff and admin chain endpoint after activation.
