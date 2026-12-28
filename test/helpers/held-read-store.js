// #237 e2e: the real store, whose clinic authority holds each read for VET_TEST_READ_HOLD_MS while the file named by
// VET_TEST_READ_HOLD_FILE exists, then runs it unchanged. Each held read appends a line to `<file>.reads`, so the test
// can count the reads that overlapping scrapes started. Round 21 validation V1: while the file named by
// VET_TEST_BINDING_FAIL_FILE exists, the store's binding check fails at once (a transient binding read failure).
// Loaded only through held-read-hooks.js. Nothing else changes.
import { appendFileSync, existsSync } from "node:fs";
import { createStore as createRealStore } from "../../lib/store.js";

export * from "../../lib/store.js";

export function createStore(options) {
  const store = createRealStore(options);
  const file = process.env.VET_TEST_READ_HOLD_FILE;
  const ms = Number(process.env.VET_TEST_READ_HOLD_MS ?? 1500);
  const failBinding = process.env.VET_TEST_BINDING_FAIL_FILE;
  if (failBinding && typeof store.getClinicBinding === "function") {
    const getClinicBinding = store.getClinicBinding.bind(store);
    store.getClinicBinding = async (...args) => {
      if (existsSync(failBinding)) throw new Error("synthetic binding read failure");
      return getClinicBinding(...args);
    };
  }
  if (!file) return store;
  const { authority } = store;
  const read = authority.read.bind(authority);
  authority.read = async (work) => {
    if (existsSync(file)) {
      appendFileSync(`${file}.reads`, "held\n");
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
    return read(work);
  };
  return store;
}
