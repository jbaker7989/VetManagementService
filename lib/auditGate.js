import { spawnSync } from 'node:child_process';

const severities = new Set(['info', 'low', 'moderate', 'high', 'critical']);
const high = (severity) => severity === 'high' || severity === 'critical';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const ghsa = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/;
const key = (value) => `${value.package}:${value.id}`;
const escape = (value) => String(value).replace(/[&<>|`\[\]\\\r\n]/g, (char) => `&#${char.charCodeAt(0)};`);
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : NaN;
}

/** Evaluate concrete advisory identities, never inherited package severity alone. */
export function evaluateAudit(report, allowlist, { now = () => new Date() } = {}) {
  const errors = [];
  const accepted = [];
  const advisories = new Map();
  const exceptions = new Map();
  const today = new Date(now()).getTime();
  if (!Number.isFinite(today)) errors.push('Invalid audit clock.');
  if (!Array.isArray(allowlist)) errors.push('Allowlist must be an array.');
  else for (const entry of allowlist) {
    if (!isObject(entry) || !ghsa.test(entry.id) || !['package', 'reason', 'owner', 'issue'].every((field) => text(entry[field])) ||
        !/^https:\/\/github\.com\/jbaker7989\/VetManagementService\/issues\/\d+$/.test(entry.issue)) {
      errors.push('Malformed allowlist entry.');
      continue;
    }
    const added = date(entry.added);
    const expires = date(entry.expires);
    if (![added, expires].every(Number.isFinite) || added > today || expires <= today || expires <= added || expires - added > 60 * 86400000) {
      errors.push(`Invalid or expired exception: ${escape(entry.package)} / ${escape(entry.id)}.`);
      continue;
    }
    if (exceptions.has(key(entry))) errors.push('Duplicate allowlist entry.');
    exceptions.set(key(entry), entry);
  }
  try {
    if (!isObject(report) || report.error || report.auditReportVersion !== 2 || !isObject(report.vulnerabilities)) throw new Error();
    const vulnerabilities = report.vulnerabilities;
    for (const [name, vulnerability] of Object.entries(vulnerabilities)) {
      if (!isObject(vulnerability) || vulnerability.name !== name || !severities.has(vulnerability.severity) || !Array.isArray(vulnerability.via) || !vulnerability.via.length) throw new Error();
      for (const via of vulnerability.via) {
        if (typeof via === 'string') {
          if (!Object.hasOwn(vulnerabilities, via)) throw new Error();
          continue;
        }
        if (!isObject(via) || !text(via.name) || !Number.isSafeInteger(via.source) || !severities.has(via.severity) || typeof via.url !== 'string') throw new Error();
        const id = via.url.match(/^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/)?.[1];
        if (!id) throw new Error();
        if (high(via.severity)) {
          const advisory = { id, package: via.name, severity: via.severity };
          advisories.set(key(advisory), advisory);
        }
      }
    }
    // A high inherited node must lead to a concrete high advisory, not an empty cycle.
    function resolves(name, seen = new Set()) {
      if (seen.has(name)) return false;
      const next = new Set([...seen, name]);
      return vulnerabilities[name].via.some((via) => typeof via === 'string' ? resolves(via, next) : high(via.severity));
    }
    for (const [name, vulnerability] of Object.entries(vulnerabilities)) if (high(vulnerability.severity) && !resolves(name)) throw new Error();
  } catch {
    errors.push('Malformed npm audit output; audit failed closed.');
  }
  for (const advisory of advisories.values()) {
    const entry = exceptions.get(key(advisory));
    if (entry) accepted.push(entry);
    else errors.push(`New ${advisory.severity} advisory: ${escape(advisory.package)} / ${advisory.id}.`);
  }
  const ok = errors.length === 0;
  const summary = [
    '# Dependency audit', '', ok ? 'PASS: no unallowlisted high or critical advisories.' : 'FAIL: dependency audit requires attention.', '',
    ...errors.map((error) => `- ${error}`), '', '## Allowlisted advisories', '',
    '| Advisory | Package | Reason | Owner | Added | Expires | Fixing issue |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...accepted.map((entry) => `| ${['id', 'package', 'reason', 'owner', 'added', 'expires', 'issue'].map((field) => escape(entry[field])).join(' | ')} |`),
    ...(accepted.length ? [] : ['None.']), '',
  ].join('\n');
  return { ok, summary, errors, allowlisted: accepted, advisories: [...advisories.values()] };
}

export async function runAudit({ allowlist, now, execute = spawnSync } = {}) {
  let result;
  try {
    result = execute('npm', ['audit', '--omit=dev', '--json', '--audit-level=high', '--registry=https://registry.npmjs.org'], { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (result.error || ![0, 1].includes(result.status)) throw new Error();
    return evaluateAudit(JSON.parse(result.stdout), allowlist, { now });
  } catch {
    return { ok: false, summary: '# Dependency audit\n\nFAIL: npm audit could not produce a valid report; audit failed closed.\n' };
  }
}
