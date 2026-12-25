// #139 e2e: one web replica process on a shared PostgreSQL schema. It builds the app the way the process does
// (store on the PostgreSQL authority, durable state, the approval gate on that state) with the loopback OIDC
// fixture allowed, prints its port, and shuts down on SIGTERM. Settings come from the parent test's environment.
import { once } from "node:events";
import path from "node:path";
import pg from "pg";
import { createApp } from "../../server.js";
import { createStore } from "../../lib/store.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDurableState } from "../../lib/durableState.js";
import { createPostgresAuthority } from "../../lib/storage/postgresAuthority.js";

const { REPLICA_PG_URL, REPLICA_ROLE, REPLICA_SCHEMA, REPLICA_DIR, REPLICA_ENV } = process.env;
const pool = new pg.Pool({ connectionString: REPLICA_PG_URL, options: `-c role=${REPLICA_ROLE} -c search_path=${REPLICA_SCHEMA}`, max: 4 });
const authority = createPostgresAuthority({ pool, schema: REPLICA_SCHEMA });
const store = createStore({ patientsPath: path.join(REPLICA_DIR, "patients.json"), visitsPath: path.join(REPLICA_DIR, "visits.json"), authority });
const state = createDurableState({ authority: store.authority });
const approvals = createApprovalGate({ store, state, timeoutMs: 120000 });
const app = createApp({ dataStore: store, approvals, env: JSON.parse(REPLICA_ENV), allowLoopbackOIDCForTests: true,
  limits: { maxMessageChars: 4000, maxToolCallsPerTurn: 25, chatPerWindow: 3, uploadPerWindow: 10, rateWindowMs: 60000 } });
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
process.stdout.write(`${JSON.stringify({ port: server.address().port })}\n`);
process.once("SIGTERM", async () => {
  await approvals.releaseLocal();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await store.close();
  process.exit(0);
});
