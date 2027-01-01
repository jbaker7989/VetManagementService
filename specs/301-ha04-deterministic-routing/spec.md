# HA-04 deterministic replica selection

[Issue #301](https://github.com/jbaker7989/VetManagementService/issues/301)

- **AC1.** Select the replica that owns a newly issued browser session deterministically through the actual nginx affinity ring.
- **AC2.** Preserve the mid-turn kill, busy lease, recovery, no-replay, surviving approval, and replacement assertions.
- **AC3.** Pass the full HA-04 E2E file 200 times with zero failures or skips.

This story covers the HA-04 test fixture. The shipped proxy policy and session issuance are out of scope.
