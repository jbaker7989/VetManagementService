import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const harness = `
  const queue = [
    {id:'patient-proposal',tool:'upsert_patient',summary:'New patient',changes:[],localEntry:{kind:'patient'}},
    {id:'bill-proposal',tool:'upsert_visit',summary:'Update visit',changes:[],localEntry:{kind:'visit',costs:[{item:'Exam',amount:193.42,type:'vet-fee'}]}}
  ];
  const requests = [];
  let uploadStarted = false;
  const json = body => new Response(JSON.stringify(body), {headers:{'Content-Type':'application/json'}});
  window.fetch = async (url, options = {}) => {
    if (url === '/api/session') return json({sessionId:'review-session'});
    if (url === '/api/me') return json({role:'staff',capabilities:{}});
    if (url.startsWith('/api/actions?')) return json(queue);
    if (url.startsWith('/api/actions/') || url === '/api/upload') {
      requests.push({url, body: JSON.parse(options.body)});
      document.body.dataset.testRequests = requests.map(request => request.url).join(' ');
      if (url === '/api/upload') return new Response(JSON.stringify({type:'done'})+String.fromCharCode(10));
      const index = queue.findIndex(action => url.includes(action.id));
      if (index !== -1) queue.splice(index,1);
      return json({status:'approved'});
    }
    return json([]);
  };
  const tick = setInterval(() => {
    const patient = document.querySelector('#pending-patient-proposal');
    const bill = document.querySelector('#pending-bill-proposal');
    if (patient && bill && !requests.length) {
      const phone = patient.querySelector('[data-local-owner=phone]');
      const edit = bill.querySelector('[data-local-bill]');
      if (!phone || !edit) return;
      phone.value = '555-0142';
      patient.querySelector('[data-decision=approve]').click();
      return;
    }
    if (bill && requests.length === 1 && !patient) {
      const edit = bill.querySelector('[data-local-bill]');
      edit.click();
      const amount = bill.querySelector('[data-cost-amount]');
      if (amount?.value !== '193.42') return;
      amount.value = '72.91';
      bill.querySelector('[data-decision=approve]').click();
      return;
    }
    if (requests.length === 2 && !bill && !uploadStarted) {
      uploadStarted = true;
      const files = new DataTransfer(); files.items.add(new File(['Spotted dog'], 'intake.txt'));
      const input = document.querySelector('#fileInput'); input.files = files.files;
      input.dispatchEvent(new Event('change'));
    }
    if (requests.length === 3) {
      const [person, invoice, upload] = requests;
      if (person.body.localFields?.owner?.phone === '555-0142' && invoice.body.localFields?.costs?.[0]?.amount === 72.91 && upload.body.filename === 'intake.txt') {
        document.body.dataset.localProposal = 'passed';
      }
      clearInterval(tick);
    }
  }, 45);
`;

test("#193 browser AC1: approval cards send private entries locally and text intake is selectable", { timeout: 30000 }, async (t) => {
  assert.ok(process.env.QA_CHROME, "Set QA_CHROME to Chromium or Chrome");
  const root = new URL("../../public/", import.meta.url);
  const html = await readFile(new URL("index.html", root), "utf8");
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end(html.replace('<script type="module" src="/app.js"></script>', `<script>${harness}</script><script type="module" src="/app.js"></script>`));
    } else if (/^\/[\w-]+\.(js|css)$/.test(req.url)) {
      res.setHeader("Content-Type", req.url.endsWith(".js") ? "text/javascript" : "text/css");
      try { res.end(await readFile(new URL(req.url.slice(1), root))); }
      catch { res.statusCode = 404; res.end(); }
    } else { res.statusCode = 404; res.end(); }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const profile = await mkdtemp(path.join(os.tmpdir(), "vet193-browser-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const { stdout } = await run(process.env.QA_CHROME,
    ["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`,
      "--virtual-time-budget=8000", "--dump-dom", `http://127.0.0.1:${server.address().port}/`], { timeout: 22000 });
  assert.ok(stdout.includes('data-local-proposal="passed"'), stdout.match(/<body[^>]*>/)?.[0] ?? "No review outcome rendered");
});
