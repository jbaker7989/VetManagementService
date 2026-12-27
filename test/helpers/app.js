import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createApp } from "../../server.js";
import { createStore } from "../../lib/store.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { importLegacyFixture } from "./legacyJson.js";

// TEST_CLINIC_LOCATION stands in for VET_CLINIC_LOCATION so medication writes can form FDA prescription records.
export const TEST_CLINIC_LOCATION = "Test Clinic, 1 Test St, Testville";

export async function createTempStore({ patients = [], visits = [], storeOptions = {} } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-agent-test-"));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  const patientsPath = path.join(memory, "patients.json");
  const visitsPath = path.join(memory, "visits.json");
  await Promise.all([
    writeFile(patientsPath, JSON.stringify(patients, null, 2)),
    writeFile(visitsPath, JSON.stringify(visits, null, 2)),
  ]);

  // #209: startup no longer imports the files; seed the clinic through the explicit import instead.
  if (patients.length || visits.length) {
    if (storeOptions.authority) await importLegacyFixture(memory, { store: createStore({ patientsPath, visitsPath, ...storeOptions }) });
    else await importLegacyFixture(memory);
  }
  const store = createStore({ patientsPath, visitsPath, clinicLocation: TEST_CLINIC_LOCATION, ...storeOptions });
  return {
    directory,
    patientsPath,
    visitsPath,
    store,
    async close() {
      await store.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export function browserFetch(url) {
  return (route, options = {}) => fetch(`${url}${route}`, {
    ...options,
    headers: {
      Origin: url,
      ...(options.headers ?? { "X-Requested-With": "vet-agent" }),
    },
  });
}

export async function issueSession(app) {
  const response = await app.fetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
    body: "{}",
  });
  return (await response.json()).sessionId;
}

export async function startTestApp({
  patients = [],
  visits = [],
  response = "Stub response",
  pendingIntakes,
  approvals,
  audit,
  limits,
  onPrompt,
  veterinarians,
  env = {},
  sessionRegistry,
} = {}) {
  const temp = await createTempStore({ patients, visits });
  const sessions = [];
  const approvalGate = approvals ?? createApprovalGate({ store: temp.store, timeoutMs: 1000 });
  const app = createApp({
    dataStore: temp.store,
    // K1 (#190): test servers run in development mode unless a test is about production mode.
    env: { VET_MODE: "development", ...env },
    sessions: sessionRegistry,
    pendingIntakes,
    approvals: approvalGate,
    audit,
    limits,
    veterinarians,
    getSession: async (sessionId, context) => {
      const listeners = new Set();
      const session = { sessionId, prompts: [] };
      sessions.push(session);
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(message) {
          session.prompts.push(message);
          if (onPrompt) {
            await onPrompt({
              message,
              sessionId,
              context,
              store: temp.store,
              approvals: approvalGate,
              emit: (event) => {
                for (const listener of listeners) listener(event);
              },
            });
          }
          for (const listener of listeners) {
            listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: response } });
          }
        },
      };
    },
  });

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  const url = `http://127.0.0.1:${server.address().port}`;
  const fetch = browserFetch(url);
  const sessionId = await issueSession({ fetch });

  return {
    url,
    fetch,
    sessionId,
    sessions,
    approvals: approvalGate,
    ...temp,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      await temp.close();
    },
  };
}
