# Analysis

The old test makes up to six model requests under independently issued session IDs. The temporary upstream addresses are part of nginx's ring, so a hard-coded ID would not identify a particular process across runs. Observing nginx's decision for one ordinary browser session works for either networking mode and for changes to the ring. Marking whichever live process owns the session as A still lets the test kill that exact process and boot its replacement at the same address.

The observation must distinguish one upstream from a failover chain. No session or chat selection attempt will be repeated. Startup readiness and pending approval polling remain necessary for their existing purposes.
