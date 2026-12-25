// #87 e2e: the real store, with the operations named in VET_TEST_STORE_FAULTS (comma separated) throwing the raw
// text a failing SQLite disk produces. Loaded only through failing-store-hooks.js.
import { createStore as createRealStore } from "../../lib/store.js";

export const STORE_FAULT = "SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error";

export function createStore(options) {
  const store = createRealStore(options);
  for (const name of (process.env.VET_TEST_STORE_FAULTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    store[name] = async () => { throw new Error(STORE_FAULT); };
  }
  return store;
}
