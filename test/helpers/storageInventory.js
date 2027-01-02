import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export const STATE_ROWS = Object.freeze({
  oidcStates: "oidc_states",
  staffSessions: "staff_sessions",
  proposalOutcomes: "proposal_outcomes",
});

// Beyond module scope, check declarations whose lifetimes follow the service,
// a workflow component, or an authority connection.
const STATE_FACTORIES = new Set([
  "createApp", "start", "createAgentJobs", "createApprovalGate", "createAudit",
  "createChatTranscripts", "createClinicIdentity", "createDeliveryOutbox", "createIntegrationProposals",
  "createMemoryState", "createMemoryTurnLeases", "createPostgresAuthority", "createProviderPool",
  "createRateLimiter", "createRosterSlot", "createScheduler", "createSessionRegistry", "createSqliteAuthority",
  "createStaffOidc", "createTranscripts", "createTurnLeases", "createTurnLocks", "createTx", "createWorkflowAudit",
]);

const REVIEWED_COLLECTIONS = Object.freeze({
  "lib/agentSession.js:module:sessions:Map": "Live model handles. New processes use the typed database handover.",
  "lib/agents/failoverSession.js:module:FAILOVER:Set": "Static failover reason vocabulary.",
  "lib/agents/providerPool.js:module:FAILOVER:Set": "Static failover reason vocabulary.",
  "lib/agents/registry.js:module:SCHEMA_FIELDS:Set": "Static agent-definition schema field names for value-free registry diagnostics (#279).",
  "lib/agents/providerPool.js:createProviderPool:providers:Set": "Provider names from deployment configuration.",
  "lib/agents/providerPool.js:createProviderPool:breakers:Map": "Each replica's outbound circuit breakers for its provider connections.",
  "lib/agents/providerPool.js:createProviderPool:cache:Map": "Short-lived eligibility lookups from database-backed eval evidence.",
  "lib/agents/providerPool.js:createProviderPool:warned:Set": "Process-local suppression of duplicate diagnostic warnings.",
  "lib/approvalGate.js:module:RUNTIME_FIELDS:Set": "Static list of runtime fields excluded from persisted approvals.",
  "lib/approvalGate.js:createApprovalGate:actions:Map": "Timers and latches for active callers. Approval data is hydrated from pending_approvals.",
  "lib/approvalGate.js:createApprovalGate:listeners:Set": "Live subscriber callbacks. Proposal outcomes are stored separately.",
  "lib/archive/archiveReader.js:module:ALLOWED:Set": "Static archive-reader table permissions.",
  "lib/audit.js:createAudit:recent:Map": "Replica-local counters for stdout alerts. Request limits and retained audit evidence use the authority.",
  "lib/auditEvents.js:module:PUBLIC_INPUT_KEYS:Set": "Static audit input property vocabulary.",
  "lib/auditEvents.js:module:IMPORTED_EVENT_KEYS:Set": "Static import audit property vocabulary.",
  "lib/auditGate.js:module:severities:Set": "Static dependency audit severity vocabulary.",
  "lib/auditHistory.js:module:HISTORY_KEYS:Set": "Static audit-history query parameters.",
  "lib/auditHistory.js:module:EXPORT_KEYS:Set": "Static audit-export query parameters.",
  "lib/backups.js:module:directoryQueues:Map": "In-flight legacy snapshot import serialization. Live snapshots use the authority.",
  "lib/chatTranscripts.js:module:KINDS:Set": "Static typed handover entry kinds.",
  "lib/chatTranscripts.js:module:OUTCOMES:Set": "Static typed handover outcomes.",
  "lib/chatTranscripts.js:module:TOOLS:Set": "Static tool names permitted in typed handover.",
  "lib/clinicIdentity.js:module:STAFF_ROLES:Set": "Static staff role vocabulary.",
  "lib/clinicIdentity.js:createClinicIdentity:staff:Map": "Identity mapping built from deployment configuration. OIDC state and sessions use the authority.",
  "lib/clinicIdentity.js:createClinicIdentity:seenIds:Set": "Scratch space for staff configuration validation.",
  "lib/deliveryOutbox.js:createDeliveryOutbox:inFlight:Set": "Local delivery handles. Delivery claims and outcomes live in the authority.",
  "lib/durableState.js:createMemoryState:tables:Map": "Test and authority-less fixture state. The server uses createDurableState.",
  "lib/durableState.js:createMemoryState:windows:Map": "Authority-less fixture rate limits. The server shares the durable rate windows.",
  "lib/eval/diagnostics.js:module:CODES:Set": "Static diagnostic code vocabulary.",
  "lib/eval/diagnostics.js:module:OUTCOMES:Set": "Static eval outcome vocabulary.",
  "lib/eval/diagnostics.js:module:CANCEL_CODES:Set": "Static eval cancellation code vocabulary.",
  "lib/eval/syntheticGuard.js:module:CONTEXT_NAMES:Set": "Static filenames recognized by the synthetic eval guard.",
  "lib/httpAudit.js:module:OUTCOMES:Set": "Static audit outcomes.",
  "lib/httpAudit.js:module:ACTOR_TYPES:Set": "Static audit roles.",
  "lib/httpAudit.js:module:CONTAINERS:Set": "Static audit container names.",
  "lib/integrationProposals.js:module:SENSITIVE_INTAKE_FIELDS:Set": "Static names of review-only fields.",
  "lib/integrationProposals.js:createIntegrationProposals:clientSessions:Map": "A session reuse hint. Machine chat sessions and proposal outcomes are stored in the authority.",
  "lib/legacyHistoryImport.js:module:CHANGE_KINDS:Set": "Static legacy history import types.",
  "lib/metrics.js:module:METHODS:Set": "Static HTTP method labels.",
  "lib/metrics.js:module:OUTCOMES:Set": "Static outcome labels.",
  "lib/metrics.js:module:TURN_SOURCES:Set": "Static workflow source labels.",
  "lib/metrics.js:module:TURN_OUTCOMES:Set": "Static turn outcome labels.",
  "lib/publicError.js:module:PUBLIC_CODES:Set": "Static client-safe error codes.",
  "lib/requestGuard.js:module:probePaths:Set": "Static health endpoint paths.",
  "lib/requestGuard.js:module:scopes:Set": "Static API permission names.",
  "lib/eval/specialistReport.js:module:behaviors:Map": "Per-process cache of each draft agent's behaviour digest, keyed by agent and recomputed when the active catalog changes.",
  "lib/rx/behavior.js:module:EXCLUDED:Set": "Paths outside the Rx behavior digest.",
  "lib/rx/drugCatalog.js:module:STOP_WORDS:Set": "Static stop words for catalog search.",
  "lib/rx/foodAnimals.js:module:LOOKUP:Map": "Index of versioned food-animal synonyms.",
  "lib/rx/foodAnimals.js:module:NOT_FOOD:Set": "Static exclusions for food-animal species.",
  "lib/rx/safetyAlerts.js:module:SYSTEMIC:Set": "Static administration route labels.",
  "lib/rx/species.js:module:SYNONYMS:Map": "Static species synonym lookup.",
  "lib/rx/species.js:module:WEAK_TERMS:Set": "Static ambiguous species terms.",
  "lib/scheduledWork.js:createScheduler:intervals:Set": "Local timer handles. The authority holds the schedule leases.",
  "lib/scheduledWork.js:createScheduler:inFlight:Map": "Local job promises for shutdown. The authority holds the schedule leases.",
  "lib/storage/postgresAuthority.js:module:RETRYABLE:Set": "Static PostgreSQL transaction retry codes.",
  "lib/storage/postgresAuthority.js:module:BUSY:Set": "Static PostgreSQL contention codes.",
  "lib/storage/postgresAuthority.js:createPostgresAuthority:heldLocks:Set": "Handles for closing database advisory locks on shutdown.",
  "lib/storage/sqliteAuthority.js:createTx:statements:Map": "Prepared statement cache for a database transaction.",
  "lib/storage/sqliteAuthority.js:createSqliteAuthority:held:Map": "Handles for cleaning up fenced database leases on shutdown, with their pre-commit refresh (#309).",
  "lib/turnLocks.js:createTurnLocks:busy:Set": "Authority-less doubles and eval only. The service acquires durable turn leases.",
  "lib/workflowAudit.js:createWorkflowAudit:activeRuns:Set": "Replica-local active handles. Start, progress and terminal events are stored in the authority.",
  "lib/workflowAudit.js:createWorkflowAudit:counters:Map": "Per-live-run progress counters. Durable start and progress rows keep the recovery evidence.",
  "server.js:createApp:hosted:Map": "Local handover cursor. New processes start from the database's typed transcript.",
  "server.js:createApp:localTurns:Set": "This process's turn lease handles, released on drain (#181). The leases are rows in the authority (HA-04).",
  "server.js:createApp:metricsInflight:Map": "Coalesces concurrent metric reads from durable sources.",
});

export function findUnreviewedCollections(file, source, reviewed = REVIEWED_COLLECTIONS) {
  const ast = parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true });
  const allocations = [];
  const seen = new Set();

  function inspect(node, scope, binding) {
    if (node.type === "FunctionDeclaration" && scope === "module" && STATE_FACTORIES.has(node.id?.name)) {
      inspect(node.body, node.id.name);
      return;
    }
    if (node.type.includes("Function")) return;
    if (node.type === "VariableDeclarator") {
      if (node.init) inspect(node.init, scope, node.id.name);
      return;
    }
    if (node.type === "Property" && !node.computed && binding) {
      inspect(node.value, scope, `${binding}.${node.key.name ?? node.key.value}`);
      return;
    }
    const callee = node.callee;
    const kind = callee?.object?.name === "globalThis" ? callee.property?.name ?? callee.property?.value : callee?.name;
    if (node.type === "NewExpression" && ["Map", "Set"].includes(kind)) {
      const line = node.loc.start.line;
      const name = binding ?? `anonymous@${line}`;
      const key = `${file}:${scope}:${name}:${kind}`;
      if (!Object.hasOwn(reviewed, key) || seen.has(key)) allocations.push({ key, name, line });
      seen.add(key);
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) inspect(item, scope, binding);
      } else if (child?.type) {
        inspect(child, scope, binding);
      }
    }
  }

  inspect(ast, "module");
  return allocations;
}

export async function reviewRepositoryCollections() {
  const files = (await readdir(path.join(ROOT, "lib"), { recursive: true })).filter((file) => file.endsWith(".js"));
  const targets = ["server.js", ...files.map((file) => `lib/${file.split(path.sep).join("/")}`)].sort();
  const results = await Promise.all(targets.map(async (file) => findUnreviewedCollections(file, await readFile(path.join(ROOT, file), "utf8"))));
  return results.flat();
}
