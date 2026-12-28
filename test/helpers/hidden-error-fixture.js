export const PATIENT = "Synthetic Error Patient 252";
export const PG_URL = "postgres://synthetic@db.invalid/clinical";
export const INTERNAL_URL = "http://10.252.0.1/clinical";
export const LEAK = /Synthetic Error Patient 252|postgres:\/\/synthetic|10\.252\.0\.1|SYNTHETIC_PRIVATE/;
export const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/;

export function hiddenFault(operation) {
  return Object.assign(new Error(`EIO: ${PATIENT} (${operation}), ${PG_URL}, ${INTERNAL_URL}`, {
    cause: new Error("SYNTHETIC_PRIVATE cause"),
  }), { code: "EIO", detail: "SYNTHETIC_PRIVATE detail" });
}
