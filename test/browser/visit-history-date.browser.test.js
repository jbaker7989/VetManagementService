import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createApp } from "../../server.js";
import { createTempStore } from "../helpers/app.js";
import { call, clinicEnv, serve, signIn } from "../helpers/audit-history.js";
import { startOidcProvider } from "../helpers/oidc-provider.js";

const run = promisify(execFile);

test("#93 AC1/AC2 browser: staff see the local check-in date and the undated visit ID", { timeout: 30000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to a Chromium or Chrome executable");
  const patient = { id: "p-0093", name: "Synthetic Cat", species: "cat" };
  const checkedInAt = "2026-04-12T00:30:00.000Z";
  const temp = await createTempStore({ patients: [patient], visits: [
    { id: "v-0012", patientId: patient.id, checkedInAt, reasonForVisit: "Limping", status: "checked-in" },
    { id: "v-0013", patientId: patient.id, reasonForVisit: "Older entry", status: "closed" },
  ] });
  t.after(() => temp.close());
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  t.after(() => provider.close());
  const app = await serve(createApp({
    dataStore: temp.store,
    env: clinicEnv({ issuer: provider.issuer }),
    allowLoopbackOIDCForTests: true,
    getSession: async () => { throw new Error("Visit history must not use a model"); },
  }));
  t.after(() => app.close());
  const headers = await signIn(app.base, provider);
  const me = await call(app.base, "/api/me", { headers });
  assert.equal(me.status, 200);
  assert.equal(JSON.parse(me.body).capabilities.auditRead, true);

  const harness = `
    const list = document.getElementById("patientsList");
    const observer = new MutationObserver(() => {
      const entries = list.querySelectorAll('[data-patient-id="p-0093"] .visit-history-entry');
      if (entries.length !== 2) return;
      document.body.dataset.visitHistory = encodeURIComponent(JSON.stringify({
        labels: [...entries].filter(entry => entry.checkVisibility()).map(entry => entry.firstChild.textContent.trim()),
        expectedDate: new Date(${JSON.stringify(checkedInAt)}).toLocaleDateString(),
      }));
      observer.disconnect();
    });
    observer.observe(list, { childList: true });
  `;
  // Relay the signed-in requests to the real app. Add a page probe to capture dates in Chrome's locale and time zone.
  const relay = await serve(createServer(async (req, res) => {
    if (req.url === "/visit-history-qa.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(harness);
      return;
    }
    try {
      const response = await call(app.base, req.url, { headers, method: req.method,
        ...(req.method === "POST" ? { headers: { ...headers, "Content-Type": "application/json" }, body: {} } : {}),
      });
      const contentType = response.headers["content-type"] ?? "text/plain";
      const body = req.url === "/" ? response.body.replace('<script type="module" src="/app.js"></script>',
        '<script src="/visit-history-qa.js"></script><script type="module" src="/app.js"></script>') : response.body;
      res.writeHead(response.status, { "Content-Type": contentType }).end(body);
    } catch {
      res.writeHead(502).end();
    }
  }));
  t.after(() => relay.close());
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-visit-history-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=10000", "--dump-dom", relay.base,
  ], { timeout: 20000 });

  const result = stdout.match(/data-visit-history="([^"]+)"/);
  assert.ok(result, "both visit history entries rendered");
  const { labels, expectedDate } = JSON.parse(decodeURIComponent(result[1]));
  assert.deepEqual(labels, [`${expectedDate} · Limping · checked-in ·`, "v-0013 · Older entry · closed ·"]);
});
