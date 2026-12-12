// Storage errors carry a stable code and HTTP-style status. Messages are generic:
// they never include paths, record values or raw driver text (the cause keeps that privately).

export class StorageError extends Error {
  constructor(message, { code = "STORAGE_UNAVAILABLE", status = 503, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "StorageError";
    this.code = code;
    this.status = status;
    this.expose = true;
  }
}

export const storageUnavailable = (cause) => new StorageError("Clinic storage unavailable", { code: "STORAGE_UNAVAILABLE", cause });
export const storageBusy = (cause) => new StorageError("Clinic storage is busy; retry the request", { code: "STORAGE_BUSY", cause });
export const storageWriteFailed = (cause) => new StorageError("Clinic storage could not commit the change", { code: "STORAGE_WRITE_FAILED", cause });
export const requestConflict = () => new StorageError("This request ID was already used for a different operation", { code: "REQUEST_CONFLICT", status: 409 });

export function isSqliteError(error) {
  return error?.code === "ERR_SQLITE_ERROR" || typeof error?.errcode === "number";
}

export function isBusy(error) {
  return isSqliteError(error) && (error.errcode === 5 || error.errcode === 6 || /database is (locked|busy)/i.test(error.message ?? ""));
}
