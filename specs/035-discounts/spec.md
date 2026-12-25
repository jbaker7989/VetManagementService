# #35 Explicit discounts and credits

Follow K3 and K4 of the round 6 plan. Constitution read before implementation.

1. Charges (vet-fee, medication, procedure, other) must be nonnegative whole cents.
2. Discounts must be negative whole cents with a trimmed reason of 3–200 characters; tool, MCP and store enforce the same rules.
3. Office charge uses the gross veterinarian fee. The computed total must be at least zero; a zero bill is allowed.
4. Approval bill previews highlight discounts and show escaped reasons, gross subtotal, discounts and total.
5. Existing bills, including negative non-discount lines, remain readable and unchanged until costs are written.

No credit balances, refunds or per-role discount limits in this story. No new routes or environment variables.
