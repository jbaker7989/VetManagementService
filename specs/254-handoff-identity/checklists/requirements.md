# Requirements checklist for #254

- [x] CHK001 Does AC1 name every approved identity field and specify where the decision and stored attribution get their identity? [AC1]
- [x] CHK002 Is the caller's mutability specified separately from the lifetime of the root snapshot? [AC1, AC2]
- [x] CHK003 Is the treatment of scopes and unknown fields explicit? [Clarifications]
- [x] CHK004 Does the integration requirement define allowed and denied outcomes, the store boundary, and the durable evidence to inspect? [AC3]
- [x] CHK005 Does the E2E requirement name the authenticated entry, the worker, and the readback affected by the attempted change? [AC4]
- [x] CHK006 Does the plan keep #255 clinic policy separate and map every acceptance criterion to a named test task? [Plan, T03–T05]
- [x] CHK007 Are the required claims for positive authorization, optional clinic evidence, and unknown fields defined? [Round 25 clarifications, T07]
- [x] CHK008 Are root reuse, same-root retries, and invalid serialized envelopes tied to observable permission or durable audit outcomes? [Round 25 clarifications, T07–T08]
- [x] CHK009 Is the expected distinction between authenticated admission and worker attribution verifiable across a normal request and its validation retry? [Round 25 clarifications, T09]
