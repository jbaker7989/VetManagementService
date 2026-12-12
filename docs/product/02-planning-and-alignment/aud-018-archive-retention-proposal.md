# AUD-001 #18 archive and retention proposal

Status: PARTIAL POLICY DECISION — 2026-12-12. The user specified 90-day retention for audit evidence; that duration is approved for all audit-event classes and supersedes the earlier 7-year/1-year proposals. The target, retention clock, identities, hold/disposition controls and deployment remain draft. No cloud resources, credentials, retention locks, holds or deletion jobs have been created. #18 remains open.

Related: [issue18](https://github.com/jbaker7989/VetManagementService/issues/18), [cycle3plan](cycle-3-audit-development-plan.md), [auditPRD](prd-durable-audit-history.md).
Assumptions: minimal versioned audit metadata, one clinic per authority volume, occasional investigation/restore, no raw clinical revisions/prompts/documents/contacts in the archive. Event volume, approved jurisdiction/region and AWS accounts are not yet supplied.

## Recommended target

Use S3 general-purpose buckets in a dedicated archive AWS account, separate from the application account, in the clinic's approved data region. Start with S3 Standard and no cold-tier transition; revisit tiering after measuring actual object sizes/access and restore needs. The application continues to run locally or in cloud through the same archive transport port.

Propose fixed-retention Object Lock in COMPLIANCE mode for approved production classes, with Versioning and bucket-owner-enforced ownership. Compliance-mode retained versions cannot have their retention shortened. Object Lock protects versions; it does not prevent new versions or delete markers, so verification must enumerate versions and reject unexpected duplicates. Governance mode permits privileged bypass and is suitable for a separate synthetic integration sandbox, not proof of the production requirement. [AWS Object Lock behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)

With a uniform 90-day period, one bucket per approved environment/region with clinic/class prefixes can enforce the same default without separate retention buckets. Separate buckets remain an isolation option. The runtime cannot choose or weaken retention. Bucket names/account/region remain placeholders until approved; no locks are activated by this document.

An alternative is a managed WORM service already approved by the clinic. It must pass the same real append-only, locked-version, access-separation and isolated-restore tests through the adapter. A local file or container volume does not qualify as the independent target.

## User-selected retention duration

The user selected 90 days. Apply this duration to all audit-event classes. This is an audit-metadata decision; clinical records and protected revision payloads have a separate data-retention scope. Deployment and hold/disposition approval are still required before activation.

|Class|Proposed minimum protected period|Included evidence|
|---|---|---|
|Clinical accountability|90 days|Clinical changes, proposals/decisions/outcomes, clinical disclosures, exports and linked integration actions|
|Audit governance|90 days|History access/export, policy changes, holds/releases, disposition approvals, integrity manifests and restore signoffs|
|Identity and security|90 days|Authentication outcomes, access denials and security-relevant principal/configuration changes|
|Routine operations|90 days|Successful routine heartbeat/backup/delivery diagnostics that are not needed to reconstruct clinical work|

Classification follows the event's purpose. A failed/partial delivery or workflow affecting a clinical record is Clinical accountability, even when emitted by a background job. Unclassified actions stay queued and alert for classification; they never receive the shortest retention silently.

For the initial adapter, retention starts at the immutable object's first creation, matching bucket defaults. Keep original event time and importedAt separately. This means old imported evidence receives the full new retention period; the owner must approve the resulting over-retention/cost or choose a more complex event-time policy before implementation.

Account closure stops new access and triggers an inventory/export/owner notification; it does not erase retained evidence or release holds. The previously proposed lifetime-of-clinic retention is superseded only if this finite schedule is explicitly approved. Protected clinical revisions and idempotency result payloads need a separate source-data schedule; this metadata proposal does not authorize retaining them forever or copying them to the archive.

## Holds, redaction and disposition

A legal/investigation hold is independent of elapsed retention and remains until an authorized release. Give the hold role only the required hold-management permissions; the runtime cannot add or remove holds. [AWS hold/retention rules](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)

Proposed process: a designated clinic compliance owner opens a case with a bounded record/time/event scope; an independent security operator applies it to exact object versions and to the corresponding source evidence. Both approvals, object version inventory, reason code and outcome are recorded. New matching events inherit the case hold. Releasing a hold requires the same two-party review and does not shorten remaining fixed retention.

Never edit a locked event to redact it. First prevent the value from entering the event through metadata allowlists. If a defect captures a forbidden value, restrict retrieval, open an incident and record a safe correction/supersession. Any destruction conflict while fixed retention remains is escalated to the owner before choosing such retention; do not claim an emergency delete mechanism exists in compliance mode.

After retention expires and all holds are released, a separate disposition role may delete exact object versions only against an approved manifest. Verify completion and retain a minimal disposition certificate (event IDs/hashes, policy/case/version, approvers and counts) in the governance class; no raw payload. Runtime roles, ordinary rotation and application users cannot invoke disposition. Initially keep automatic expiry deletion disabled until that workflow passes review; measure the resulting excess retention/cost.

## Separation of access and encryption

|Role|Allowed purpose|Explicitly excluded|
|---|---|---|
|Application/archive writer|Append class-scoped immutable objects using short-lived credentials and conditional creation|Read/export, delete/version-delete, changing bucket/retention/holds, key administration|
|Verifier/restore operator|Read exact versions, retention/hold configuration and inventory into isolated recovery storage|Writing/replacing archive objects or releasing holds|
|Hold administrator|Apply/release holds against approved cases|Application writes, unilateral disposition|
|Disposition operator|Approved expired/unheld versions only|Bypassing unexpired protection or self-approving a deletion|
|Key/security administrator|Key and account controls under change approval|Routine application data access|

Use TLS, SSE-KMS with keys owned by the archive account, Block Public Access and disabled ACLs. Scope identity/resource policies to explicit principals and clinic/class prefixes; use source-account/source-ARN conditions for service integrations where applicable. Protect key disabling/deletion with separate approvals: immutable encrypted bytes are not recoverable if their key is lost. [AWS S3 security guidance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html)

## Delivery, integrity and restore

Append only committed events. Batch within one clinic/retention class under bounded count/byte/time limits. A canonical batch manifest binds ordered event IDs, source sequence, payload hashes, previous manifest hash, schema and policy version; keep acknowledged object version IDs in a checkpoint. Authenticate the manifest with the approved verifier trust/key design, rather than claiming an attacker who can rewrite every hash is detectable.

Use conditional creation and deterministic keys to make retries safe. An acknowledgement advances the local checkpoint only after target acceptance; a crash between acceptance and checkpoint replays the same object. Unexpected existing version/hash is an integrity incident, never an overwrite. Gaps/duplicates/modified content must be detected during verification, including delete-marker/new-version cases.

Proposed operational targets: archive acknowledged within 5 minutes of commit; alert when oldest pending age exceeds 5 minutes or capture/append repeatedly fails; daily count/sequence reconciliation; monthly isolated restore drill; initial restore objective 4 hours for a clinic's audit history. These are proposed acceptance targets, not measured service guarantees. An archive lag alert must not silently discard local events.

Use CloudWatch backlog/capture/integrity metrics and alarms, CloudTrail data events, and encrypted server-access logs in a separate logging destination. Object-Lock buckets cannot be S3 server-access-log destinations. Assign a named operator and test the notification path before release. [AWS monitoring](https://docs.aws.amazon.com/AmazonS3/latest/userguide/monitoring-overview.html), [Object Lock operational constraints](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock-managing.html)

The restore operator retrieves exact versions into an isolated environment and verifies manifest authenticity, sequence coverage, IDs, counts and classification before rebuilding history. Reconcile imported cutoff/unknown attribution. A new application deployment must be able to recover without the original application host or its runtime credentials.

## Cost and sizing approval

Budget storage for retained versions, requests, KMS, monitoring/logging, inventory, retrieval and transfer; a second region/account replica adds another set of applicable charges. Small per-event objects can make request costs material, so bounded class-homogeneous batching is the initial design. No cold-class transition is proposed before access size and recovery tests are known. [Current AWS pricing dimensions](https://aws.amazon.com/s3/pricing/)

Collect average event size, events/day/clinic, clinic count, batch sizes and expected investigations/restores. Estimate retained bytes as daily archived bytes multiplied by the selected retention horizon, plus versions/manifests/hold growth; apply current prices for the approved region. No dollar estimate is asserted without those inputs. The owner approves a monthly budget and alert threshold before provisioning; compliance retention commits future storage that cannot simply be deleted to cut cost.

## Approval record and #18 completion gate

Approved decision: the user selected 90 days for every audit-event class on 2026-12-12. Remaining approval fields: target provider/account/region/buckets; retention clock and classification policy version; authorized owner/hold/disposition/security operators; key lifecycle controls; restore/alert targets; budget; and sandbox integration target. Those fields remain unapproved by this draft.

After approval, Claude implements the adapter/policy/verification/operational tools under cycle3 SDD/TDD. New tests must include unit policy/integrity rules, actual target permission/lock/retry/outage integration and normal CLI isolated archive/restore E2E. A synthetic sandbox proves only its own configured controls; production immutability requires verifying the approved deployment's actual lock, identities, key access and restore. Codex independently executes all required gates, then independent Claude review follows before #18 Done. #20 still owns wider release signoff.
