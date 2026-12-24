// #18 archive policy schema. Every value is explicit: there are NO default retention durations, classes,
// hold or disposition settings. A `draft` policy is never activatable; a `test` policy must declare itself
// synthetic and is refused in production; a `production` policy must be `approved` with an approval record
// and COMPLIANCE-mode retention. The draft proposal (docs/product/02-planning-and-alignment/
// aud-018-archive-retention-proposal.md) is unapproved, so nothing in this repository can activate production.
import { z } from "zod";
import { archiveError } from "./errors.js";
import { minRetentionDays, retainedClassEntry } from "../storage/retainedTables.js";

const CODE = /^[a-z][a-z0-9_-]{0,31}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const MATCH = /^[a-z][a-z0-9_.-]{0,62}(\.\*)?$/;
const PREFIX = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const positive = (max) => z.number().int().min(1).max(max);
const approvals = z.object({ enabled: z.boolean(), requiredApprovals: z.number().int().min(2).max(5) }).strict();

const schema = z.object({
  policyFormat: z.literal(1),
  policyVersion: z.string().regex(VERSION),
  status: z.enum(["draft", "test", "approved"]),
  environment: z.enum(["test", "production"]),
  synthetic: z.literal(true).optional(),
  note: z.string().max(1000).optional(),
  approval: z.object({
    approvedBy: z.string().min(1).max(128), approvedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/), reference: z.string().min(1).max(256),
  }).strict().optional(),
  target: z.object({
    provider: z.literal("s3"),
    region: z.string().min(1).max(64),
    endpoint: z.string().url().optional(),
    forcePathStyle: z.boolean().optional(),
    prefix: z.string().regex(PREFIX),
  }).strict(),
  classes: z.record(z.string().regex(CODE), z.object({
    bucket: z.string().regex(BUCKET),
    retention: z.object({ mode: z.enum(["COMPLIANCE", "GOVERNANCE"]), days: positive(36500) }).strict(),
  }).strict()).refine((value) => Object.keys(value).length >= 1 && Object.keys(value).length <= 16),
  classification: z.array(z.object({ match: z.string().regex(MATCH), class: z.string().regex(CODE) }).strict()).min(1).max(256),
  batching: z.object({ maxEvents: positive(10000), maxBytes: z.number().int().min(1).max(16 * 1024 * 1024) }).strict(),
  delivery: z.object({
    maxAttempts: positive(10), baseDelayMs: z.number().int().min(0).max(60000), maxBatchesPerRun: positive(10000), alertAfterMs: positive(7 * 24 * 3600 * 1000),
  }).strict(),
  holds: approvals,
  disposition: approvals,
}).strict();

export function validatePolicy(input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw archiveError("POLICY_INVALID");
  const policy = parsed.data;
  const classNames = Object.keys(policy.classes);
  if (policy.classification.some((rule) => !classNames.includes(rule.class))) throw archiveError("POLICY_INVALID");
  // #53 retained-table classes (lib/storage/retainedTables.js): always COMPLIANCE with at least the table's minimum
  // retention, in every environment, and never a destination for audit events (they hold table rows in their own
  // sequence). A retained table with rows but no class is refused at run time (lib/archive/retained.js).
  for (const name of classNames) {
    const retained = retainedClassEntry(name);
    const { mode, days } = policy.classes[name].retention;
    if (retained && (mode !== "COMPLIANCE" || days < minRetentionDays(retained.minYears))) throw archiveError("POLICY_INVALID");
  }
  if (policy.classification.some((rule) => retainedClassEntry(rule.class))) throw archiveError("POLICY_INVALID");
  const buckets = classNames.map((name) => policy.classes[name].bucket);
  if (new Set(buckets).size !== buckets.length) throw archiveError("POLICY_INVALID"); // one class per bucket (separate retention)
  if (policy.status === "test" && (policy.environment !== "test" || policy.synthetic !== true)) throw archiveError("POLICY_INVALID");
  if (policy.status !== "test" && policy.synthetic) throw archiveError("POLICY_INVALID");
  if (policy.environment === "production" && policy.status === "approved") {
    if (!policy.approval) throw archiveError("POLICY_INVALID");
    if (Object.values(policy.classes).some((cls) => cls.retention.mode !== "COMPLIANCE")) throw archiveError("POLICY_INVALID");
    if (policy.target.endpoint && /^http:/.test(policy.target.endpoint)) throw archiveError("POLICY_INVALID");
  }
  if (policy.environment === "production" && policy.status === "test") throw archiveError("POLICY_INVALID");
  return deepFreeze(policy);
}

// Throws unless the policy may drive real archive writes/holds/disposition in this process environment.
export function assertActivatable(policy, { nodeEnv = process.env.NODE_ENV } = {}) {
  if (policy.status === "draft") throw archiveError("POLICY_DRAFT");
  if (policy.status === "test") {
    if (nodeEnv === "production") throw archiveError("POLICY_TEST_IN_PRODUCTION");
    return policy;
  }
  if (policy.status !== "approved" || policy.environment !== "production" || !policy.approval) throw archiveError("POLICY_NOT_APPROVED");
  return policy;
}

// Exact action, or "prefix.*". Unmatched actions return null (never a default/shortest class).
export function classify(policy, action) {
  for (const rule of policy.classification) {
    if (rule.match.endsWith(".*") ? action.startsWith(rule.match.slice(0, -1)) : action === rule.match) return rule.class;
  }
  return null;
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
