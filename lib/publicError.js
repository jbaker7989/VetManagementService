// #87 (K3): which error text may leave the process. Staff (NDJSON streams, upload summaries), the model (tool
// results) and MCP clients see an error's message only when the error says it is safe: `expose: true`, a code in
// PUBLIC_CODES, or a zod validation error (worded from its issues). Everything else is replaced by fixed text, and
// the operator log records reviewed metadata. Driver, provider and file-system text can carry paths, URLs and
// record values, so hidden messages stay out of both responses and logs.
import { getSystemErrorMap } from "node:util";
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
const IO_CODES = /^(SQLITE_(IOERR|FULL|CORRUPT|CANTOPEN|READONLY|NOTADB)\w*|EIO|ENOSPC|EROFS|EACCES|EPERM|EMFILE|ENOENT)$/;
const IO_TEXT = /\b(SQLITE_(IOERR|FULL|CORRUPT|CANTOPEN|READONLY|NOTADB)\w*|disk I\/O error|EIO|ENOSPC|EROFS)\b/;
// Match actual symbolic codes. A general uppercase pattern would also accept a patient or identifier.
const LOG_CODES = Object.freeze([
  ...Array.from(getSystemErrorMap().values(), ([code]) => code),
  "ERR_SQLITE_ERROR", "SQLITE_IOERR", "SQLITE_FULL", "SQLITE_CORRUPT", "SQLITE_CANTOPEN", "SQLITE_READONLY", "SQLITE_NOTADB",
  "08003", "08006", "23503", "23505", "25P03", "25P04", "40001", "40P01", "55P03", "57014", "57P01", "57P02", "57P03",
  "AUDIT_UNAVAILABLE", "LEASE_FENCED", "REQUEST_CONFLICT", "STORAGE_BUSY", "STORAGE_UNAVAILABLE", "STORAGE_WRITE_FAILED",
  "artifact_mismatch", "artifact_missing", "artifact_unlisted", "invalid_content", "invalid_manifest", "missing_manifest",
]);
const LOG_CLASSES = Object.freeze([
  "AggregateError", "DOMException", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError",
  "BudgetExceeded", "CatalogArtifactError", "DatabaseError", "RxModelError", "RxTimeoutError", "RxValidationError",
  "StorageError", "WorkflowAuditUnavailable",
]);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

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

// Callers supply a fixed operation label and, when available, a service-generated correlation UUID.
export function logHiddenError(err, { log, context = "error", correlationId } = {}) {
  if (typeof log !== "function") return;
  const isNativeError = Error.isError(err);
  const className = isNativeError ? Object.getPrototypeOf(err)?.constructor?.name : undefined;
  const fallbackClass = isNativeError ? "Error" : "NonError";
  const errorClass = LOG_CLASSES.includes(className) ? className : fallbackClass;
  const code = err?.code;
  const metadata = [`class=${errorClass}`];
  if (LOG_CODES.includes(code)) metadata.push(`code=${code}`);
  if (typeof correlationId === "string" && correlationId.length === 36 && UUID.test(correlationId)) {
    metadata.push(`correlationId=${correlationId}`);
  }
  log(`${context}: hidden from client (${reasonCode(err)}) ${metadata.join(" ")}`);
}

// The text a client may see. With a log sink, hidden errors produce one metadata-only line.
export function publicMessage(err, fallback, diagnostics) {
  if (isPublicError(err)) return err instanceof ZodError ? zodText(err) : err.message;
  logHiddenError(err, diagnostics);
  return fallback;
}
