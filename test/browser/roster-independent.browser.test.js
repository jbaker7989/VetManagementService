// Independent #138 review: cancelling the edit form must reset once and leave it usable.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

test("#138 browser: cancelling a roster edit resets once and leaves the form usable", { timeout: 30000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to a Chromium executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-roster-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const [html, script, paging] = await Promise.all([
    readFile(new URL("../../public/roster.html", import.meta.url), "utf8"),
    readFile(new URL("../../public/roster.js", import.meta.url), "utf8"),
    readFile(new URL("../../public/paging.js", import.meta.url), "utf8"),
  ]);
  const harness = `<script>
    window.fetch = async () => new Response("[]", { headers: { "Content-Type": "application/json" } });
    window.addEventListener("DOMContentLoaded", () => {
      const form = document.getElementById("roster-form");
      const name = document.getElementById("vet-name");
      let resets = 0;
      form.addEventListener("reset", () => resets++);
      form.querySelector('[type="reset"]').click();
      setTimeout(() => { name.value = "Dr. Next Entry"; }, 100);
      setTimeout(() => {
        document.body.dataset.resets = String(resets);
        document.body.dataset.nameAfterCancel = name.value;
      }, 500);
    });
  </script>`;
  const server = createServer((req, res) => {
    if (req.url === "/paging.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(paging);
    }
    res.setHeader("Content-Type", req.url === "/roster.js" ? "text/javascript" : "text/html");
    res.end(req.url === "/roster.js" ? script : html.replace('<script type="module" src="/roster.js"></script>', harness + '<script type="module" src="/roster.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { stdout } = await promisify(execFile)(process.env.QA_CHROME, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=1000", "--dump-dom", `http://127.0.0.1:${server.address().port}`,
  ], { timeout: 18000 });
  assert.match(stdout, /data-resets="1"/, "one cancel must dispatch exactly one reset");
  assert.match(stdout, /data-name-after-cancel="Dr\. Next Entry"/, "typing after cancel must persist");
});

test("#138 browser: the roster follows advertised API pages so administrators can manage entries after row 100", { timeout: 30000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to a Chromium executable");
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet-roster-paging-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const assets = Object.fromEntries(await Promise.all(["roster.html", "roster.js", "paging.js"].map(async (name) =>
    [name, await readFile(new URL(`../../public/${name}`, import.meta.url), "utf8")])));
  const harness = `<script>
    const rows = Array.from({ length: 105 }, (_, i) => ({ id: "vet-" + i, name: "Dr. Page " + i, active: true, revision: 1 }));
    window.fetch = async (url) => {
      const offset = Number(new URL(url, location.href).searchParams.get("offset") || 0);
      return new Response(JSON.stringify(rows.slice(offset, offset + 100)), { headers: {
        "Content-Type": "application/json", "X-Total-Count": "105", ...(offset === 0 ? { "X-Next-Offset": "100" } : {})
      } });
    };
    window.addEventListener("load", () => setTimeout(() => {
      document.body.dataset.rosterRows = String(document.querySelectorAll("#roster-table tbody tr").length);
      document.querySelector('[data-action="edit"][data-id="vet-104"]')?.click();
      document.body.dataset.lastEdit = document.getElementById("vet-id").value;
    }, 500));
  </script>`;
  const server = createServer((req, res) => {
    if (req.url.endsWith(".js")) {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(assets[req.url.slice(1)]);
    }
    res.setHeader("Content-Type", "text/html");
    res.end(assets["roster.html"].replace('<script type="module" src="/roster.js"></script>', harness + '<script type="module" src="/roster.js"></script>'));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { stdout } = await promisify(execFile)(process.env.QA_CHROME, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--virtual-time-budget=1500", "--dump-dom", `http://127.0.0.1:${server.address().port}`,
  ], { timeout: 18000 });
  assert.match(stdout, /data-roster-rows="105"/, "every advertised roster page must be rendered");
  assert.match(stdout, /data-last-edit="vet-104"/, "the last page must be editable");
});
