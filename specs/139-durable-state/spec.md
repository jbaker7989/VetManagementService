# Spec: DB-06 durable session and workflow state (#139)

**Issue:** #139 · **Epic:** #133 DB-001 · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-9.md` (#139, K1, K3, K5)

## User story
As an operator, I want restarts and extra replicas not to lose sign-ins or pending work.

## Acceptance criteria
- **AC1 Tables.** `oidc_states`, `staff_sessions`, `chat_sessions`, `pending_intakes`, `pending_approvals`,
  `proposal_outcomes` and `rate_windows` exist on both adapters (SQLite DDL, PostgreSQL `003-durable-state.sql`).
  Every row has `expires_at`. `rate_windows` is `UNLOGGED` on PostgreSQL.
- **AC2 Port.** The new transaction operations are in `AUTHORITY_TX_METHODS`, implemented on both adapters, and
  covered by the shared contract suite. Single-use takes are atomic (`DELETE … RETURNING`), rate windows are one
  atomic upsert.
- **AC3 OIDC.** Login state is stored under a SHA-256 of the state value, and its nonce and PKCE verifier are
  AES-256-GCM encrypted under a key derived from the state, so a database row alone is useless. The state is
  single-use: a replayed callback is refused, also on another replica. Staff sessions are stored under a SHA-256 of
  the cookie value, so a database reader cannot replay a cookie.
- **AC4 Sessions.** Staff sessions and chat sessions survive a restart and are valid on every replica.
- **AC5 Pending uploads.** A previewed intake is single-use across processes.
- **AC6 Approvals.** The approval gate's actions are stored as JSON (the whole action, so K3 `baseVersion` survives).
  They survive a restart instead of being cancelled at shutdown (`cancelAll` is no longer called), can be decided
  on any replica, and expire with a durable `expired` terminal. Restart recovery does not close a proposal that is
  still pending.
- **AC7 Integration outcomes.** MCP proposal outcomes are stored, so polling works across restarts and replicas.
- **AC8 Rate limits.** Fixed windows are shared across processes.
- **AC9 Sweep.** One expiry sweep runs on the existing recovery interval and removes expired rows.
- **AC10 Replicas.** An e2e test runs two app processes on one PostgreSQL: a sign-in and a chat session from one are
  valid on the other, an OIDC state from one cannot be replayed on the other, and rate limits are shared.
- **AC11 Docs.** The "one web replica" limitation is removed from `docs/security/aud-001-oidc-setup.md`.

## Out of scope
- #141's table registry (K2): the coordinator adds these tables at integration.
- #34's `baseVersion` check itself (K3). This story only stores the action generically.
- Resuming an agent turn after a restart. The agent's in-memory conversation is gone; a decision after a restart
  still applies (or rejects) the stored change and records its terminal.
