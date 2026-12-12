const STAFF_ROLES = new Set(["admin", "veterinarian", "staff"]);

export function createClinicIdentity(env = process.env) {
  const rawClinicId = env.VET_CLINIC_ID;
  if (rawClinicId && (typeof rawClinicId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(rawClinicId))) {
    throw new Error("VET_CLINIC_ID must be a stable clinic identifier");
  }
  const clinicId = rawClinicId || null;
  let staff = new Map();
  if (env.VET_STAFF_MEMBERS) {
    try {
      const members = JSON.parse(env.VET_STAFF_MEMBERS);
      if (!clinicId || !Array.isArray(members)) throw new Error();
      const seenIds = new Set();
      for (const member of members) {
        if (!member || typeof member !== "object" || typeof member.sub !== "string" || !member.sub.trim() ||
          typeof member.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(member.id) ||
          !STAFF_ROLES.has(member.role) || (member.clinicId !== undefined && member.clinicId !== clinicId) || staff.has(member.sub) || seenIds.has(member.id)) throw new Error();
        staff.set(member.sub, Object.freeze({ type: "staff", id: member.id, clinicId, role: member.role }));
        seenIds.add(member.id);
      }
    } catch {
      throw new Error("VET_STAFF_MEMBERS must map unique OIDC subjects to staff IDs and valid roles for VET_CLINIC_ID");
    }
  }
  return Object.freeze({
    clinicId,
    staff: (subject) => staff.get(subject) ?? null,
    machine(client) {
      if (!client || typeof client.id !== "string") return null;
      return Object.freeze({ type: "integration", id: client.id, clinicId, role: "integration", scopes: [...client.permissions].sort() });
    },
    system(id = "service") {
      return Object.freeze({ type: "system", id, clinicId, role: "service" });
    },
    anonymous() {
      return Object.freeze({ type: "anonymous", id: null, clinicId, role: null });
    },
  });
}
