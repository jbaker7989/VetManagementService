import { once } from "node:events";
import { createApp } from "../../../../../server.js";
import { createTempStore, browserFetch } from "../../../../../test/helpers/app.js";
const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Bound Pet", species: "cat" }] });
await temp.store.bindClinic("north");   // volume previously served by clinic "north" with OIDC
const app = createApp({ dataStore: temp.store, env: {} });  // restarted WITHOUT VET_CLINIC_ID / OIDC
const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
const f = browserFetch(`http://127.0.0.1:${server.address().port}`);
const r = await f("/api/patients"); console.log("unconfigured server on north volume: GET /api/patients ->", r.status, await r.text());
const e = (await temp.store.listAuditEvents()).at(-1); console.log("event clinicId:", e.clinicId, "actor:", JSON.stringify(e.actor));
server.close(); await temp.close();
