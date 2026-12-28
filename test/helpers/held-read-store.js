// #237 e2e: the real store, whose clinic authority holds each read for VET_TEST_READ_HOLD_MS while the file named by
// VET_TEST_READ_HOLD_FILE exists, then runs it unchanged. Each held read appends a line to `<file>.reads`, so the test
// can count the reads that overlapping scrapes started. Loaded only through held-read-hooks.js. Nothing else changes.
import { appendFileSync, existsSync } from "node:fs";
import { createStore as createRealStore } from "../../lib/store.js";

export * from "../../lib/store.js";

export function createStore(options) {
  const store = createRealStore(options);
  const file = process.env.VET_TEST_READ_HOLD_FILE;
  const ms = Number(process.env.VET_TEST_READ_HOLD_MS ?? 1500);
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
