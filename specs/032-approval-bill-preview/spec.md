# #32 Approval bill preview

Issue: https://github.com/jbaker7989/VetManagementService/issues/32
Base: af10adb, feat/office-charge. Constitution read before implementation.

Staff must see the exact costs and total that approval saves. Acceptance criteria:

1. Cost proposals preview `applyOfficeCharge`, shared with the store.
2. A high-risk `totalCost` row shows before/after and a calculated badge; it is excluded from proposed audit fields.
3. Before/after cost lists render item, type and amount to two decimals, including the office label.
4. An agent office line is replaced and explained.
5. Untyped lines show "no office charge: lines not categorized".
6. Approval persists previewed values for add/change/remove/replacement/legacy bills.
7. Non-cost proposals keep their existing diff.
8. Unit, real-store integration and Chrome approval-card tests pass; all dynamic HTML is escaped.

No new routes, permissions, audit schemas, environment variables or billing policy.
