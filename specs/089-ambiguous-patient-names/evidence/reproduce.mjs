// #89 reproduction on the production code under test: run from the repository root with
// `node specs/089-ambiguous-patient-names/evidence/reproduce.mjs`. Synthetic data in a temp SQLite store only.
import { findPatientForModel } from "../../../lib/modelViews.js";
import { planIntake } from "../../../lib/intake.js";
import { createTempStore } from "../../../test/helpers/app.js";

const owner = (name) => ({ name, phone: "555-0100" });
const temp = await createTempStore({ patients: [
  { id: "p-0001", name: "Max", species: "dog", owner: owner("Ann Synthetic") },
  { id: "p-0002", name: "Max", species: "rabbit", owner: owner("Ann Synthetic") },
  { id: "p-0003", name: "Max", species: "cat", owner: owner("Bob Example") },
] });
const show = async (label, fn) => {
  try { console.log(label, JSON.stringify(await fn())); } catch (error) { console.log(label, "throws", error.code ?? "", error.message); }
};
await show("findPatient({name:'Max'}) ->", () => temp.store.findPatient({ name: "Max" }));
await show("findPatient({name:'Max', ownerName:'Ann Synthetic'}) ->", () => temp.store.findPatient({ name: "Max", ownerName: "Ann Synthetic" }));
await show("findVersion('patients',{name:'Max', ownerName:'Ann Synthetic'}) ->", async () => (await temp.store.findVersion("patients", { name: "Max", ownerName: "Ann Synthetic" }))?.record?.id);
await show("find_patient model view {name:'max'} ->", () => findPatientForModel(temp.store, { name: "max" }));
await show("planIntake Max/Ann Synthetic row ->", async () => {
  const plan = await planIntake(temp.store, [{ name: "Max", species: "dog", "owner.name": "Ann Synthetic", breed: "Basset" }]);
  return { items: plan.items.map(({ action, record }) => ({ action, id: record.id })), rejected: plan.rejected };
});
await show("findPatients exists ->", () => typeof temp.store.findPatients);
await temp.close();
