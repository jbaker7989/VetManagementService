import assert from "node:assert/strict";
import { runToolCall } from "@earendil-works/pi-agent-core";

export const privateFields = Object.freeze({
  staffId: "canary-staff-id-193",
  deaRegistration: "CZ1234567",
  accessToken: "canary-access-token-193",
  billingAccount: "canary-billing-account-193",
});
export const ownerContact = Object.freeze({
  phone: "+1 202 555 0142", email: "canary-owner-193@example.test", address: "193 Canary Place",
});
export const staffAndPrice = Object.freeze({ staffName: "Dr Synthetic", totalCost: 193.42 });

export const patient = {
  id: "p-193", name: "Synthetic Tilly", species: "dog", breed: "Mixed", dateOfBirth: "2020-01-01",
  owner: { name: "Synthetic Owner", ...ownerContact, ...privateFields }, ...privateFields,
};
export const visit = {
  id: "v-193", patientId: patient.id, status: "in-treatment", reasonForVisit: "Sore paw", diagnosis: "Sprain",
  assignedVeterinarian: "Dr Synthetic", totalCost: 193.42,
  treatmentLog: [{ note: `Examined paw. Callback ${ownerContact.phone} or ${ownerContact.email}.`, performedBy: "Dr Synthetic", ...privateFields }],
  medications: [{ name: "Carprofen", dosage: "25 mg", prescribedBy: "Dr Synthetic", ownerName: "Synthetic Owner", prescriberStaffId: privateFields.staffId, ...privateFields }],
  costs: [{ item: "Exam", type: "vet-fee", amount: 193.42, ...privateFields }],
  ownerReminder: { message: "Hello Synthetic Owner", forDate: "2027-01-01" },
  followUp: { scheduled: true, reason: "Check paw", date: "2027-01-01", ...privateFields },
  ...privateFields,
};

export function noCanaries(value, excluded = { ...privateFields, ...ownerContact }) {
  const serialized = JSON.stringify(value);
  for (const [field, marker] of Object.entries(excluded)) {
    assert.ok(!serialized.includes(String(marker)), `outbound input contains ${field}`);
  }
}

export async function toolResult(tools, name, args = {}) {
  const call = { type: "toolCall", id: `call-${name}`, name, arguments: args };
  const assistantMessage = { role: "assistant", content: [call] };
  const outcome = await runToolCall(call, { tools, assistantMessage, context: { messages: [assistantMessage], tools } });
  return outcome.result;
}
