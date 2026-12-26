// #217: two "processes" (two stores, each with its own authority connection) over one clinic authority, on SQLite
// always and on PostgreSQL 16 when VET_PG_TEST_URL is set. Each call makes its own directory or schema.
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { sqliteFactory } from "../storage-contract/sqliteFactory.js";

export const DESK = { type: "staff", id: "desk-1", clinicId: null, role: "staff" };
export const PG_SKIP = process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16";

export const ADAPTERS = [
  ["SQLite", sqliteFactory, false],
  ["PostgreSQL", async (t) => (await import("../storage-contract/postgresFactory.js")).postgresFactory(t), PG_SKIP],
];

export async function twoProcesses(t, factory) {
  const fixture = await factory(t);
  const secondAuthority = fixture.make();
  await secondAuthority.ready();
  // The SQLite fixture closes only its first authority; the PostgreSQL fixture closes every one it made.
  if (factory === sqliteFactory) t.after(() => secondAuthority.close());
  const storeOver = (authority) => createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"), authority,
  });
  return { fixture, first: storeOver(fixture.authority), second: storeOver(secondAuthority) };
}
