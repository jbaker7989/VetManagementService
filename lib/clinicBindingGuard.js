// #25: decides whether this process's configured clinic may serve a data volume.
//
// A volume becomes bound to a clinic the first time a clinic-scoped deployment serves it. The binding is
// retained twice: the `.clinic-id` marker beside the data and the `clinic_id` metadata in the SQL authority.
// Omitting or changing VET_CLINIC_ID must never turn a bound volume back into an anonymous local one, so
// the decision always compares the configured clinic with BOTH retained identities, read from storage.
//
// Shared by the HTTP server (server.js ensureClinicBinding) and the MCP stdio server (#17). The error is
// deliberately generic: it never names the configured or retained clinic, paths or storage details.

const CLINIC_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export class ClinicConfigurationError extends Error {
  constructor(cause) {
    super("Clinic storage unavailable", cause ? { cause } : undefined);
    this.name = "ClinicConfigurationError";
    this.code = "CLINIC_CONFIGURATION_UNAVAILABLE";
    this.status = 503;
    this.expose = true;
  }
}

const isClinic = (value) => typeof value === "string" && CLINIC_PATTERN.test(value);
const isIdentity = (value) => value === null || isClinic(value);

// Pure decision over an already-read binding report. Returns normally when safe; throws otherwise.
export function decideClinicBinding({ clinicId = null, binding }) {
  if (clinicId !== null && !isClinic(clinicId)) throw new ClinicConfigurationError();
  if (!binding || typeof binding !== "object") throw new ClinicConfigurationError();
  const { markerClinicId, authorityClinicId, bound } = binding;
  if (!isIdentity(markerClinicId) || !isIdentity(authorityClinicId) || typeof bound !== "boolean") throw new ClinicConfigurationError();
  const retained = [markerClinicId, authorityClinicId].filter((value) => value !== null);
  if (bound !== retained.length > 0) throw new ClinicConfigurationError();
  if (retained.length === 2 && markerClinicId !== authorityClinicId) throw new ClinicConfigurationError();
  if (!bound) return; // genuinely unbound: local anonymous use, or first binding by a configured clinic
  // A bound volume is served only by the clinic it is bound to. A half-written binding (crash between the
  // marker and the authority write) may be completed by that same clinic, never erased by an absent one.
  if (clinicId === null || retained.some((value) => value !== clinicId)) throw new ClinicConfigurationError();
}

// Resolves when this process may serve dataStore as clinicId (null = no clinic configured).
export async function assertClinicConfiguration({ dataStore, clinicId = null } = {}) {
  if (!dataStore || typeof dataStore !== "object") throw new ClinicConfigurationError();
  if (typeof dataStore.getClinicBinding !== "function") {
    // A store with no binding concept at all cannot hold a retained clinic binding; anything that can
    // bind (or any configured clinic) must be able to report its binding before it is trusted.
    if (clinicId === null && typeof dataStore.bindClinic !== "function") return;
    throw new ClinicConfigurationError();
  }
  let binding;
  try {
    binding = await dataStore.getClinicBinding();
  } catch (error) {
    throw new ClinicConfigurationError(error);
  }
  decideClinicBinding({ clinicId, binding });
}
