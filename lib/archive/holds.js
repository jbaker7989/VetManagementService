// #18 legal hold and disposition tooling. Both require an ACTIVATABLE policy (drafts refused), an explicitly
// enabled policy section, and an approved case/manifest naming exact object versions with at least the policy's
// number of DISTINCT approvers. Under a synthetic test policy every case must itself be marked synthetic.
// Disposition never bypasses provider locks: it refuses held or unexpired versions, and the provider still
// enforces COMPLIANCE retention if the tool were bypassed. The returned certificate holds IDs/codes only.
import { assertActivatable } from "./policy.js";
import { archiveError } from "./errors.js";
import { assertRoleTransport } from "./port.js";
import { KEY_PATTERN } from "./batch.js";

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const CODE = /^[a-z][a-z0-9_-]{0,31}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,1023}$/;
const VERSION_ID = /^[A-Za-z0-9+/=._:-]{1,1024}$/; // provider version ids (AWS ids include + / =)
const MAX_OBJECTS = 1000;

// A case may only name this clinic's own archive batches (same prefix, clinic and declared class): the hold and
// disposer identities are bucket-wide, so an unbound key could reach another clinic's evidence.
const inClinicKeySpace = (policy, clinicId, object) => {
  const match = KEY_PATTERN.exec(object.key);
  return Boolean(match) && match.groups.prefix === policy.target.prefix && match.groups.clinicId === clinicId && match.groups.archiveClass === object.archiveClass;
};

function validateCase(policy, input, { section, idField, invalid, disabled, nodeEnv, clinicId }) {
  assertActivatable(policy, { nodeEnv });
  if (!policy[section].enabled) throw archiveError(disabled);
  const fail = () => { throw archiveError(invalid); };
  if (typeof clinicId !== "string" || !clinicId) fail();
  if (!input || typeof input !== "object" || !ID.test(input[idField] ?? "")) fail();
  if (policy.status === "test" && input.synthetic !== true) fail();
  const approvals = input.approvals;
  if (!Array.isArray(approvals) || approvals.length < policy[section].requiredApprovals || approvals.length > 10) fail();
  if (approvals.some((a) => !a || !ID.test(a.by ?? "") || !CODE.test(a.role ?? ""))) fail();
  if (new Set(approvals.map((a) => a.by)).size !== approvals.length) fail();
  const objects = input.objects;
  if (!Array.isArray(objects) || objects.length < 1 || objects.length > MAX_OBJECTS) fail();
  for (const object of objects) {
    if (!object || !Object.hasOwn(policy.classes, object.archiveClass) || !KEY.test(object.key ?? "") || object.key.includes("..") ||
      typeof object.versionId !== "string" || !VERSION_ID.test(object.versionId) || !inClinicKeySpace(policy, clinicId, object)) fail();
  }
  return input;
}

export function validateHoldCase(policy, holdCase, { nodeEnv, clinicId } = {}) {
  validateCase(policy, holdCase, { section: "holds", idField: "caseId", invalid: "HOLD_CASE_INVALID", disabled: "HOLDS_DISABLED", nodeEnv, clinicId });
  if (!CODE.test(holdCase.reason ?? "")) throw archiveError("HOLD_CASE_INVALID");
  return holdCase;
}

export function validateDispositionManifest(policy, manifest, { nodeEnv, clinicId } = {}) {
  return validateCase(policy, manifest, { section: "disposition", idField: "manifestId", invalid: "DISPOSITION_MANIFEST_INVALID", disabled: "DISPOSITION_DISABLED", nodeEnv, clinicId });
}

export async function applyLegalHold({ hold, policy, holdCase, status, nodeEnv, clinicId }) {
  validateHoldCase(policy, holdCase, { nodeEnv, clinicId });
  assertRoleTransport(hold, "hold");
  if (!["ON", "OFF"].includes(status)) throw archiveError("HOLD_CASE_INVALID");
  let applied = 0;
  for (const object of holdCase.objects) {
    await hold.setLegalHold({ ...object, status });
    applied += 1;
  }
  return { caseId: holdCase.caseId, status, applied };
}

export async function executeDisposition({ operator, disposer, policy, manifest, now = Date.now(), nodeEnv, clinicId }) {
  validateDispositionManifest(policy, manifest, { nodeEnv, clinicId });
  assertRoleTransport(operator, "operator");
  assertRoleTransport(disposer, "disposer");
  const deleted = [];
  const refused = [];
  for (const object of manifest.objects) {
    const ref = { archiveClass: object.archiveClass, key: object.key, versionId: object.versionId };
    let state;
    try {
      state = await operator.describeVersion(ref);
    } catch (error) {
      refused.push({ ...ref, code: error.code === "ARCHIVE_NOT_FOUND" ? "not_found" : "unavailable" });
      continue;
    }
    if (state.legalHold === "ON") { refused.push({ ...ref, code: "held" }); continue; }
    if (state.retention?.retainUntil && Date.parse(state.retention.retainUntil) > now) { refused.push({ ...ref, code: "retention_active" }); continue; }
    try {
      await disposer.deleteVersion(ref);
      deleted.push(ref);
    } catch (error) {
      refused.push({ ...ref, code: error.code === "ARCHIVE_DENIED" ? "provider_denied" : "unavailable" });
    }
  }
  return {
    certificate: "vetscribe.audit-archive.disposition", manifestId: manifest.manifestId, policyVersion: policy.policyVersion,
    executedAt: new Date(now).toISOString(), approvals: manifest.approvals.map(({ by, role }) => ({ by, role })), deleted, refused,
  };
}
