// #190 F4: a launcher outside the Node test runner that embeds the exported factory and gate with an env lacking
// VET_MODE. It prints one JSON line describing what it observed. Synthetic data only.
import { createTempStore } from "./app.js";
import { createApp } from "../../server.js";
import { createApprovalGate } from "../../lib/approvalGate.js";

const result = { testRunner: Boolean(process.env.NODE_TEST_CONTEXT) };
const temp = await createTempStore({ patients: [{ id: "p1", name: "Rex", species: "dog" }] });
try {
  try {
    createApp({ dataStore: temp.store, env: {} });
    result.app = "built";
  } catch (error) {
    result.app = "refused";
    result.appMessage = error.message;
  }
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  gate.configurePrescribers({ env: {}, roster: { list: async () => [] } });
  gate.propose("s1", "upsert_patient", { id: "p1", breed: "Collie" }, "chat");
  let rows;
  while (!(rows = await gate.list("s1")).length) await new Promise(setImmediate);
  await gate.whenRecorded(rows[0].id);
  try {
    result.approved = await gate.approve("s1", rows[0].id, { type: "anonymous", id: null, clinicId: null, role: null });
  } catch (error) {
    result.approveCode = error.code;
  }
  result.breed = (await temp.store.findPatient({ id: "p1" })).breed ?? null;
  await gate.cancelAll();
} finally {
  await temp.close();
}
console.log(JSON.stringify(result));
