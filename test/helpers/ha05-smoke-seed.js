// Runs from /app via stdin in the synthetic Compose project.
import { randomBytes, randomUUID } from "node:crypto";
import { store, veterinarians } from "./lib/agentSession.js";
import { createDatabaseRoster } from "./lib/rosterStore.js";
import { createClinicIdentity } from "./lib/clinicIdentity.js";
import { createDurableState } from "./lib/durableState.js";
import { staffSessionKey } from "./lib/staffOidc.js";

const identity = createClinicIdentity();
const vet = identity.staff("oidc|synthetic-vet");
const admin = identity.staff("oidc|synthetic-admin");
const roster = createDatabaseRoster({ authority: () => store.authority });
veterinarians.use(roster);
await roster.create({ name: "Dr. Synthetic", staffId: vet.id }, { actor: admin });
const patient = await store.upsertPatient({ name: "Synthetic Pet", species: "dog", owner: { name: "Synthetic Owner" } }, { actor: vet });
const visit = await store.upsertVisit({ patientId: patient.id, assignedVeterinarian: "Dr. Synthetic", status: "checked-in" }, { actor: vet });
const prescribed = await store.upsertVisit({ id: visit.id, medications: [
  { name: "carprofen", dosage: "1 tablet", frequency: "q24h", route: "oral" },
] }, { source: "chat", actor: identity.system("agent"), reviewer: vet,
  controlledApproval: { prescriberOnly: true, prescribedBy: "Dr. Synthetic", approvedBy: vet.id } });
const { name, prescribedAt } = prescribed.medications[0];
const session = randomBytes(32).toString("base64url");
const state = createDurableState({ authority: store.authority });
await state.put("staff_sessions", { id: staffSessionKey(session), data: { actor: vet, subject: "oidc|synthetic-vet" }, ttlMs: 600_000 });
await store.close();
process.stdout.write(JSON.stringify({
  cookie: `__Host-vet-staff=${session}`,
  write: { path: `/api/visits/${visit.id}/prescriptions/0/correction`,
    body: { kind: "void", reason: "Synthetic smoke rehearsal", expected: { name, prescribedAt }, idempotencyKey: randomUUID() } },
}) + "\n");
