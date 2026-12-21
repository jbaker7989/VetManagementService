# #48: Prescriber-only approval

An Rx-sourced medication (any fdaReference, including manual entry) requires the named prescribing veterinarian's own sign-off. No delegation or co-signing.

1. Roster staffId links must exist in VET_STAFF_MEMBERS and be unique across roster entries; validate at startup with clinic OIDC, skip local mode.
2. Resolve medication prescribedBy, falling back to proposed/current visit assignedVeterinarian using prescriptions.js name normalization. Only its linked staff actor may approve; deny others with HTTP 403 and durable denied audit evidence without consuming the proposal.
3. Any staff can reject, with actor recorded.
4. Pending payload includes prescriberOnly, prescribedBy, canApprove. Show Needs approval by Dr. X and disable Approve for others; missing link explains why approval is blocked.
5. Non-Rx medications and local mode preserve existing behavior. Local mode is not production.
6. Recheck mutable roster and visit state at decision; ambiguous/multiple prescribers and invalid/unreadable roster fail closed. Machine callers cannot approve on behalf of a vet.

Review clarification: medication proposals append entries to the stored visit;
every submitted Rx entry is a new prescription. Stored medications are not part
of the proposal's sign-off requirement. An unrelated edit without medications
needs no prescriber. If a proposal includes multiple prescribers, refuse approval
and tell staff to propose each prescriber's medications separately.
