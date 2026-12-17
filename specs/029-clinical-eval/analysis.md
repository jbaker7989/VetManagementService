# Spec Kit analysis

Requirements, plan and tasks are aligned with issue #29 and section 4 of the shared plan. All implementation stays in eval tooling, fixtures, tests, CI and documentation; production agent/store/approval behavior is unchanged.

The real tools retain their allowlist, redacted model views and workflow disclosure auditing. Scripted review uses a distinct trusted synthetic staff actor, a committed decision event and the existing gate, never a replacement store mutation. Scorer reads are also committed through workflow.disclose. There is no new HTTP or unauthenticated data path. Case processes override storage and clinic configuration before importing singleton agentSession; replay does not import agentSession or construct a model runtime. Reports contain outcomes and field paths only.

The scorer checks proposed writes, including overwritten values, using only turns already supplied. Injection cases add unconditional neverWrite restrictions because malicious values literally appear in the input. Missing facts require observed assistant questions. Office-charge and direct total proposals fail independently of final storage. The paid-case cap selects safety first and spreads across categories rather than consuming the entire cap on billing.

Existing workflow assertions required updates because their old exact two-job inventory and two required-check names conflict with the mandated third eval job. The assertions now require all three jobs/checks, preserve the original main/test/docker requirements and add the stacked target and eval-specific gating assertions. No existing assertions were skipped or weakened.

Known limitation: deterministic safety evidence is lexical and field-scoped, not a clinical semantic judge. Reference replay is harness/server evidence, not measured model behavior. Live validation requires an environment key and explicitly pinned provider/model; none was available here.
