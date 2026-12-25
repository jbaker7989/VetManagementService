# #76 Re-weigh refreshes weightRecordedAt

## Acceptance criteria

- AC1 Every patient write containing a positive weight timestamps that weighing at save time, including legacy and unchanged weights. Changed weights also refresh; null clears both fields; omitted weight preserves both.
- AC2 Staff or local development can POST `/api/patients/:id/confirm-weight` with `{ weightKg }` to confirm the currently stored positive weight without approval or an LLM. Different values fail with 400. The compare, revision and `patient.weight_confirmed` audit event commit atomically.
- AC3 Approval cards display "weight re-confirmed" for an unchanged proposed positive weight. Other unchanged fields remain omitted.
- AC4 Ask Rx offers "Confirm current weight" for stale or undated positive weights using the configured age limit, updates its context after success, and shows failures without claiming success.

## Clarify

K1 and K4 bind this story; K2 and K3 remain outside scope. Coordinator approval msg_fc265d5bf084 authorizes the limited diff, atomic store-method and rx-context threshold extensions. No new route grants machine access. The server owns timestamps; confirming a weight never accepts a caller-supplied date.

## Scenarios

A legacy patient at 30 kg is saved at 30 kg and can obtain a calculated dose. A later same-value re-weigh refreshes a stale date. A concurrent changed weight makes an old confirmation fail rather than overwrite it. Staff can confirm without creating an approval request. An unchanged weight proposal explains its timestamp effect in the review queue.
