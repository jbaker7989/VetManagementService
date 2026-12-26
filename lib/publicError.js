// #87 (K3): which error text may leave the process. Staff (NDJSON streams, upload summaries), the model (tool
// results) and MCP clients see an error's message only when the error says it is safe: `expose: true`, a code in
// PUBLIC_CODES, or a zod validation error (worded from its issues). Everything else is replaced by fixed text, and
// the detail goes to the operator log under a closed reason code. Driver, provider and file-system text can carry
// paths, URLs and record values, so it is never shown.
import { ZodError } from "zod";

// Codes whose messages are written for the reader (value-free by construction where they are thrown).
export const PUBLIC_CODES = Object.freeze(new Set([
  "PRESCRIPTION_RECORD_INCOMPLETE", // lib/prescriptions.js PrescriptionRecordError
  "PROVIDER_UNAVAILABLE", // lib/agents/providerPool.js ProviderUnavailableError (#214): no model provider can serve
  "TOOL_LIMIT", // server.js streamTurn: too many tools in one turn
  "VALIDATION", // generic validation code for errors thrown with field-level, value-free text
]));

export const REASON_CODES = Object.freeze([
  "validation", "conflict", "not_found", "permission_denied", "tool_limit",
  "storage_unavailable", "storage_busy", "io_error", "timeout", "internal",
]);

const MAX_ISSUES = 10;
const MAX_ISSUE_CHARS = 200;
const MAX_LOG_DETAIL = 300;
const IO_CODES = /^(SQLITE_(IOERR|FULL|CORRUPT|CANTOPEN|READONLY|NOTADB)\w*|EIO|ENOSPC|EROFS|EACCES|EPERM|EMFILE|ENOENT)$/;
const IO_TEXT = /\b(SQLITE_(IOERR|FULL|CORRUPT|CANTOPEN|READONLY|NOTADB)\w*|disk I\/O error|EIO|ENOSPC|EROFS)\b/;

const isError = (err) => err !== null && typeof err === "object" && typeof err.message === "string";

// Worded the way lib/intake.js words row errors: "path: message", never the raw issue JSON (which a zod major
// version can change).
function zodText(err) {
  return err.issues.slice(0, MAX_ISSUES)
    .map((issue) => `${issue.path?.length ? issue.path.join(".") : "input"}: ${issue.message}`.slice(0, MAX_ISSUE_CHARS))
    .join("; ");
}

export function isPublicError(err) {
  if (err instanceof ZodError) return true;
  return isError(err) && (err.expose === true || (typeof err.code === "string" && PUBLIC_CODES.has(err.code)));
}

export function reasonCode(err) {
  if (!isError(err)) return "internal";
  const code = typeof err.code === "string" ? err.code : "";
  if (code === "TOOL_LIMIT") return "tool_limit";
  if (err instanceof ZodError || code === "VALIDATION" || code === "PRESCRIPTION_RECORD_INCOMPLETE" || err.status === 400 || err.status === 422) return "validation";
  if (code === "STORAGE_BUSY") return "storage_busy";
  if (IO_CODES.test(code) || IO_TEXT.test(err.message)) return "io_error";
  if (code === "STORAGE_UNAVAILABLE" || err.status === 503) return "storage_unavailable";
  if (err.status === 409 || /CONFLICT|LEASE_FENCED|LEASE_HELD/.test(code)) return "conflict";
  if (err.status === 401 || err.status === 403) return "permission_denied";
  if (err.status === 404) return "not_found";
  if (err.name === "AbortError" || err.name === "TimeoutError" || err.constructor?.name === "RxTimeoutError" || code === "ETIMEDOUT") return "timeout";
  return "internal";
}

// One line, bounded, control characters removed: the operator log is not a channel for forged lines.
function logDetail(err) {
  const text = isError(err) ? err.message : String(err);
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, MAX_LOG_DETAIL);
}

// The text a client may see. With { log, context }, a hidden error is logged once with its reason code.
export function publicMessage(err, fallback, { log, context = "error" } = {}) {
  if (isPublicError(err)) return err instanceof ZodError ? zodText(err) : err.message;
  if (typeof log === "function") log(`${context}: hidden from client (${reasonCode(err)}): ${logDetail(err)}`);
  return fallback;
}
