# Plan

Extend the #341 proposal audit write to publish the durable row and its event marker and retire older pending drafts from the same visit and agent in one authority transaction. Recheck the admitted job, claim and live lease inside every invocation, including PostgreSQL retries. Validate that the row and event match the admitted run. Apply the session cap to the rows that will remain. A staff take or an expiry claim serialized first retains ownership. Run local callbacks after the transaction confirms its outcome.

Use the deterministic proposal request key and admitted run for acknowledgement-loss recovery. Before retiring a legacy insert-only row, record its missing creation evidence in the same transaction. The original job can then link that run from the immutable creation event after the newer draft commits. Existing in-place recovery continues to repair a surviving legacy row. Keep attempt audit and job completion fenced as in #341. Both adapters use the existing writer and audit APIs. A schema change is unnecessary.

Drain old proposal-producing workers before rollout as specified by the remediation plan.
