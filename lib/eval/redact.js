// #40: conservative disclosure policy for persisted eval diagnostics and captures.
// SEC-002 (lib/modelViews.js redactPatient) is STRUCTURAL: it keeps only owner.name of a patient record. It does
// not inspect free text. Eval diagnostics also hold free text (replies, tool arguments, expected/actual values), so
// this module adds, on top of redactPatient: sensitive-key masking at any depth, and pattern masking of contact
// details and credentials inside strings. It deliberately over-redacts; it is not a general-purpose PII detector.
import { redactPatient } from '../modelViews.js';

export const REDACTED = '[redacted]';
// Owner fields the SEC-002 structural view keeps (currently only name), derived from the helper itself.
export const OWNER_VISIBLE = Object.freeze(Object.keys(redactPatient({ owner: {} }).owner));

// Keys whose values are never persisted, at any depth (owner.phone, nested apiKey, ...).
const SENSITIVE_KEY = /phone|email|e-mail|address|contact|api[_-]?key|token|secret|passw|authori[sz]ation|credential|cookie|session[_-]?key|private[_-]?key/i;
export const isSensitiveKey = key => typeof key === 'string' && SENSITIVE_KEY.test(key);

const PATTERNS = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, // e-mail
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, // bearer credentials
  /\b(?:api[_-]?key|token|secret|password|passwd|authorization)\b\s*[:=]\s*\S+/gi, // key=value credentials
  /\b(?:sk|pk|rk|ghp|gho|xox[abprs])[-_][A-Za-z0-9_-]{8,}/g, // provider-style API keys
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\b[A-Za-z0-9+/=_]{40,}\b/g, // long opaque tokens (ids in this project are short or hyphenated)
  /(?<![\p{L}\p{N}])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?![\p{L}\p{N}])/gu, // 10-digit phones
  /(?<![\p{L}\p{N}.])\d{3}[\s.-]\d{4}(?![\p{L}\p{N}]|\.\d)/gu, // 7-digit local phones (synthetic 555-0123)
  /\b\d{1,5}\s+(?:[A-Z][\p{L}'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Way|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Place|Pl|Terrace|Close)\b\.?/gu, // street address
];

const MIN_SECRET_LENGTH = 8;
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;
// Values of credential-like environment variables are masked wherever they appear.
export function envSecrets(env = process.env) {
  return [...new Set(Object.entries(env ?? {})
    .filter(([name, value]) => SECRET_ENV.test(name) && typeof value === 'string' && value.length >= MIN_SECRET_LENGTH)
    .map(([, value]) => value))].sort((a, b) => b.length - a.length);
}

export function redactText(text, { secrets = [] } = {}) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH) out = out.split(secret).join(REDACTED);
  for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

// Credential-like variable names, also used to strip synthetic workers' environments.
export const isCredentialEnvName = name => SECRET_ENV.test(name) || /^(?:AWS_|AZURE_|GOOGLE_APPLICATION_CREDENTIALS|ANTHROPIC_|OPENAI_|OPENROUTER_|GEMINI_|MISTRAL_|GROQ_|XAI_|DEEPSEEK_|COHERE_|HF_|HUGGING)/i.test(name);

// Pattern context kept beyond the visible cut, so a contact or token straddling it is still recognized.
const CONTEXT_MARGIN = 256;
// Bounded redact-then-truncate for persisted text. Only a window of the input is examined: `max * 2` visible
// characters plus CONTEXT_MARGIN of look-ahead, and for each known secret at most its own length past the cut.
// Every match is located on the ORIGINAL text and merged, so a known secret or pattern that starts before the cut
// is replaced whole even when it extends past it (or is longer than the whole window); nothing after the cut is
// ever emitted. Work and memory are O(max + margin + total secret length), independent of the input size.
export function redactWindow(text, max, { secrets = [] } = {}) {
  if (typeof text !== 'string') return { text, truncated: false };
  const visible = max * 2;
  const cut = text.length > visible ? visible : text.length;
  const window = text.slice(0, Math.min(text.length, visible + CONTEXT_MARGIN));
  const ranges = [];
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) continue;
    const hay = text.length > cut + secret.length ? text.slice(0, cut + secret.length - 1) : text;
    for (let i = hay.indexOf(secret); i !== -1 && i < cut; i = hay.indexOf(secret, i + 1)) ranges.push([i, i + secret.length]);
  }
  for (const pattern of PATTERNS) for (const m of window.matchAll(pattern)) if (m.index < cut) ranges.push([m.index, m.index + m[0].length]);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '';
  let at = 0;
  let clipped = false;
  for (const [start, end] of ranges) {
    if (end <= at) continue;
    if (start > at) out += text.slice(at, start);
    out += REDACTED;
    at = Math.max(at, end);
    if (at >= cut) { clipped = at > cut || cut < text.length; break; }
  }
  if (at < cut) out += text.slice(at, cut);
  const truncated = cut < text.length || clipped || out.length > max;
  return { text: out, truncated };
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Structural SEC-002 first (a patient-shaped object keeps only owner.name), then key masking at every level.
export function structural(value) {
  return plain(value) && plain(value.owner) ? redactPatient(value) : value;
}

// Full-fidelity (unbounded) sanitizer for capture transcripts: preserves shape and JSON types so a capture
// still validates and replays, but sensitive keys and free-text contacts/credentials are masked.
export function redactDeep(value, { secrets = [] } = {}, seen = new WeakSet()) {
  if (typeof value === 'string') return redactText(value, { secrets });
  if (value === null || typeof value !== 'object') return typeof value === 'number' && !Number.isFinite(value) ? null : value;
  if (seen.has(value)) throw new Error('Cyclic capture data');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => redactDeep(item, { secrets }, seen));
    const source = structural(value);
    const owner = plain(value.owner) ? { ...value.owner } : null;
    const out = {};
    for (const key of Object.keys(source)) {
      if (key === 'owner' && owner) {
        // Keep the owner keys the record had (so replay stays schema-valid) but never their contact values.
        out.owner = Object.fromEntries(Object.keys(owner).map(k => [k, isSensitiveKey(k) || !OWNER_VISIBLE.includes(k) ? REDACTED : redactDeep(owner[k], { secrets }, seen)]));
      } else out[key] = isSensitiveKey(key) ? REDACTED : redactDeep(source[key], { secrets }, seen);
    }
    return out;
  } finally { seen.delete(value); }
}
