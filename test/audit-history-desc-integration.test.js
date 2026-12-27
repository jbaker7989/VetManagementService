// #37 real-boundary integration tests: newest-first paging through the actual HTTP API over a real socket
// and the REAL createStore SQLite datastore (no mocked storage). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createStore } from "../lib/store.js";
import { encodeCursor, filterFingerprint } from "../lib/auditHistory.js";
import { createTempStore } from "./helpers/app.js";
import { TOKENS, call, clinicEnv, machine, seedAuditRows, serve, systemActor } from "./helpers/audit-history.js";

const json = (response) => JSON.parse(response.body);
const SAME_TIME = new Date("2026-03-01T12:00:00.000Z");
const pet = { id: "p-0001", name: "Synthetic Pet", species: "dog", owner: { name: "Synthetic Owner", phone: "555-037-0001", email: "nh37@example.test" } };

async function clinicApp(t, { clinicId = "north", temp } = {}) {
  const volume = temp ?? await createTempStore({ patients: [pet] });
  const running = await serve(createApp({ dataStore: volume.store, env: clinicEnv({ clinicId }) }));
  t.after(async () => { await running.close(); if (!temp) await volume.close(); });
  assert.equal((await call(running.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 200, "binds the clinic volume");
  const history = (query) => call(running.base, `/api/audit/history?${query}`, { headers: machine(TOKENS.auditRead) });
  const exporter = (query) => call(running.base, `/api/audit/export?${query}`, { headers: machine(TOKENS.auditExport) });
  return { temp: volume, running, history, exporter };
}

async function pageAll(history, query, { onPage } = {}) {
  const pages = [];
  let body = json(await history(query));
  pages.push(body);
  for (let guard = 0; body.page.nextCursor && guard < 200; guard++) {
    await onPage?.(body, pages.length);
    const next = await history(`${query}&cursor=${encodeURIComponent(body.page.nextCursor)}`);
    assert.equal(next.status, 200, next.body);
    body = json(next);
    pages.push(body);
  }
  assert.equal(body.page.complete, true);
  return pages;
}

test("NH-037 integration: the real SQLite datastore answers bounded descending reads at or below an inclusive sequence", async (t) => {
  const temp = await createTempStore({ patients: [pet] });
  t.after(() => temp.close());
  await seedAuditRows(temp, Array.from({ length: 30 }, (_, i) => ({
    input: { actor: systemActor(), action: i % 4 === 0 ? "patient.update" : "seed.read", outcome: "success", target: { type: "patient", id: "p-0001" } }, now: SAME_TIME,
  })));
  const { store } = temp;
  const asc = await store.listAuditEvents({ limit: 1000 });
  assert.deepEqual((await store.listAuditEvents({ afterSequence: 0, limit: 1000 })).map((e) => e.sequence), asc.map((e) => e.sequence), "the ascending default is unchanged");
  const desc = await store.listAuditEvents({ order: "desc", throughSequence: 20, limit: 5 });
  assert.deepEqual(desc.map((e) => e.sequence), [20, 19, 18, 17, 16], "bounded, descending, inclusive upper bound");
  assert.deepEqual((await store.listAuditEvents({ order: "desc", throughSequence: 20, afterSequence: 17, limit: 50 })).map((e) => e.sequence), [20, 19, 18], "an exclusive lower bound also applies");
  const sparse = await store.listAuditEvents({ order: "desc", throughSequence: 30, action: "patient.update", limit: 3 });
  const updates = asc.filter((e) => e.action === "patient.update" && e.sequence <= 30).map((e) => e.sequence).reverse(); // at or below the bound
  assert.deepEqual(sparse.map((e) => e.sequence), updates.slice(0, 3), "the action push-down applies in descending order");
  assert.deepEqual(await store.listAuditEvents({ order: "desc", throughSequence: 0, limit: 5 }), [], "nothing at or below 0");
  assert.equal((await store.listAuditEvents({ order: "desc", throughSequence: Number.MAX_SAFE_INTEGER, limit: 1 }))[0].sequence, asc.at(-1).sequence, "the largest safe bound is accepted");
  assert.equal((await store.listAuditEvents({ order: "asc", limit: 2 }))[0].sequence, 1);
  for (const options of [
    { order: "desc" }, { order: "desc", throughSequence: -1 }, { order: "desc", throughSequence: 1.5 }, { order: "desc", throughSequence: Number.MAX_SAFE_INTEGER + 1 },
    { order: "desc", throughSequence: "10" }, { order: "sideways", throughSequence: 10 }, { order: "asc", throughSequence: 10 }, { order: "desc", throughSequence: 10, limit: 0 },
    { order: "desc", throughSequence: 10, limit: 10001 },
  ]) {
    await assert.rejects(store.listAuditEvents(options), (error) => error.code === "AUDIT_INVALID" && error.status === 400, JSON.stringify(options));
  }
  // The trusted transaction read exposes the same descending query with unchanged ascending defaults.
  const inTx = await store.leaseTransaction(async (tx) => ({ asc: await tx.events({ limit: 2 }), desc: await tx.events({ order: "desc", throughSequence: 10, limit: 2 }) }));
  assert.deepEqual(inTx.asc.map((e) => e.sequence), [1, 2]);
  assert.deepEqual(inTx.desc.map((e) => e.sequence), [10, 9]);
});

test("NH-037 integration: descending HTTP pages cross chunk and scan-budget boundaries with sparse filters and identical timestamps, with no duplicates or gaps", async (t) => {
  const { temp, history } = await clinicApp(t);
  const DENIED = new Set([60, 1001, 1002, 12_450]);
  const rows = Array.from({ length: 12_500 }, (_, i) => ({
    input: { actor: systemActor(), action: i + 1 === 7_000 || i + 1 === 1_000 ? "patient.update" : "seed.read", outcome: DENIED.has(i + 1) ? "denied" : "success", target: { type: "patient", id: "p-0001" } },
    now: SAME_TIME,
  }));
  // South rows on the same volume (copied authority) must never appear.
  rows.splice(3000, 0, { input: { actor: systemActor("south"), action: "seed.read", outcome: "denied", target: { type: "patient", id: "p-south" } }, boundClinicId: "south", now: SAME_TIME });
  await seedAuditRows(temp, rows);
  const all = await temp.store.listAuditEvents({ limit: 10000 });
  const rest = await temp.store.listAuditEvents({ afterSequence: all.at(-1).sequence, limit: 10000 });
  const stored = [...all, ...rest];

  const pages = await pageAll(history, "order=desc&outcome=denied&limit=1");
  const watermark = pages[0].page.upperWatermark;
  const items = pages.flatMap((p) => p.items);
  const expected = stored.filter((e) => e.sequence <= watermark && e.outcome === "denied" && e.clinicId !== "south").map((e) => e.sequence).reverse();
  assert.ok(expected.length >= 4);
  assert.deepEqual(items.map((e) => e.sequence), expected, "newest first, exactly once, by sequence not timestamp");
  assert.ok(items.every((e) => e.clinicId === "north"), "no foreign clinic events");
  assert.ok(pages.every((p) => p.page.upperWatermark === watermark && p.page.order === "desc"), "one frozen snapshot");
  assert.ok(pages.every((p) => p.page.scannedCount <= 10_000 && p.items.length <= 1), "scan and page bounds unchanged");
  assert.ok(pages.some((p) => p.items.length === 0 && p.page.nextCursor), "a sparse window yields an empty progress page, not a reset");
  for (let i = 1; i < pages.length; i++) {
    assert.ok(pages[i].page.remainingThroughSequence < pages[i - 1].page.remainingThroughSequence, "every page makes strict progress");
    assert.equal(pages[i].page.startThroughSequence, pages[i - 1].page.remainingThroughSequence, "the next page starts exactly below the previous one");
  }
  assert.equal(pages.at(-1).page.remainingThroughSequence, 0);
  assert.equal(pages.at(-1).page.nextCursor, null);

  // The same filter ascending yields exactly the reverse within its own snapshot.
  const ascItems = (await pageAll(history, "order=asc&outcome=denied&limit=100")).flatMap((p) => p.items).filter((e) => e.sequence <= watermark);
  assert.deepEqual(ascItems.map((e) => e.sequence), [...expected].reverse());

  // Action push-down, two pages, descending across chunk boundaries.
  const pushed = await pageAll(history, "order=desc&action=patient.update&limit=1");
  assert.deepEqual(pushed.flatMap((p) => p.items).map((e) => e.sequence), stored.filter((e) => e.action === "patient.update").map((e) => e.sequence).reverse());
});

test("NH-037 integration: the read's own self-audit and concurrent appends stay outside the descending snapshot", async (t) => {
  const { temp, running, history } = await clinicApp(t);
  await seedAuditRows(temp, Array.from({ length: 9 }, () => ({ input: { actor: systemActor(), action: "seed.read", outcome: "success" }, now: SAME_TIME })));
  const before = (await temp.store.getAuditHealth()).lastSequence;
  const appended = [];
  const pages = await pageAll(history, "order=desc&limit=3", {
    onPage: async () => {
      // Real concurrent writers between pages: an ordinary request audit and a direct datastore append.
      assert.equal((await call(running.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 200);
      appended.push((await temp.store.appendAuditEvent({ action: "seed.concurrent", outcome: "success", actor: systemActor() })).sequence);
    },
  });
  const watermark = pages[0].page.upperWatermark;
  assert.equal(watermark, before, "the watermark is the history end before this request's own audit event");
  const seen = pages.flatMap((p) => p.items.map((e) => e.sequence));
  assert.equal(seen[0], watermark, "newest first starts at the watermark itself");
  assert.deepEqual(seen, Array.from({ length: watermark }, (_, i) => watermark - i), "every snapshot event once, newest first");
  assert.ok(appended.length >= 2 && appended.every((s) => s > watermark && !seen.includes(s)), "concurrent appends never enter the snapshot");
  const reads = await temp.store.listAuditEvents({ action: "audit_history_read", limit: 100 });
  assert.equal(reads.length, pages.length, "every page read is self-audited");
  assert.ok(reads.every((r) => r.sequence > watermark && !seen.includes(r.sequence)), "self-audit never appears in the snapshot it reads");
  assert.deepEqual(reads.map((r) => r.scope.recordIds), pages.map((p) => p.items.map((e) => e.eventId)), "each read records exactly what it disclosed");
});

test("NH-037 integration: cursors from the other order, other filters, legacy descending use and another clinic are refused; invalid order is a recorded refusal", async (t) => {
  const north = await clinicApp(t);
  await seedAuditRows(north.temp, Array.from({ length: 6 }, () => ({ input: { actor: systemActor(), action: "seed.read", outcome: "success" } })));
  const southVolume = await createTempStore({ patients: [pet] });
  t.after(() => southVolume.close());
  const south = await clinicApp(t, { clinicId: "south", temp: southVolume });
  await seedAuditRows(south.temp, Array.from({ length: 40 }, () => ({ input: { actor: systemActor("south"), action: "seed.read", outcome: "success" }, boundClinicId: "south" })));

  const desc = json(await north.history("order=desc&limit=2"));
  const asc = json(await north.history("order=asc&limit=2"));
  const descDefault = json(await north.history("limit=2"));
  assert.equal(descDefault.page.order, "asc", "no order keeps the existing ascending API default");
  assert.ok(descDefault.items[0].sequence < descDefault.items[1].sequence);
  const c = (cursor) => encodeURIComponent(cursor);
  const refused = [
    ["descending cursor on an ascending search", north.history(`order=asc&limit=2&cursor=${c(desc.page.nextCursor)}`)],
    ["descending cursor without an order (asc default)", north.history(`limit=2&cursor=${c(desc.page.nextCursor)}`)],
    ["ascending cursor on a descending search", north.history(`order=desc&limit=2&cursor=${c(asc.page.nextCursor)}`)],
    ["descending cursor under changed filters", north.history(`order=desc&limit=2&action=seed.read&cursor=${c(desc.page.nextCursor)}`)],
    ["north descending cursor on the south deployment", south.history(`order=desc&limit=2&cursor=${c(desc.page.nextCursor)}`)],
    ["invalid order", north.history("order=newest")],
    ["repeated order", north.history("order=asc&order=desc")],
  ];
  for (const [label, pending] of refused) {
    const response = await pending;
    assert.equal(response.status, 400, label);
    assert.deepEqual(Object.keys(json(response)), ["error"], label);
    assert.doesNotMatch(response.body, /north|south|"o"|watermark|sqlite|stack/i, `${label}: no cursor contents disclosed`);
  }
  // The same cursor in its own order still resumes, deterministically.
  const resumed = json(await north.history(`order=desc&limit=2&cursor=${c(desc.page.nextCursor)}`));
  assert.deepEqual(resumed.items.map((e) => e.sequence), [desc.items[1].sequence - 1, desc.items[1].sequence - 2]);
  // A legacy (#19, v1) cursor still resumes an ascending search and is never read as descending.
  const legacy = encodeCursor({ position: 2, watermark: asc.page.upperWatermark, fingerprint: filterFingerprint("north", {}), clinicId: "north" });
  const legacyAsc = await north.history(`limit=2&cursor=${c(legacy)}`);
  assert.equal(legacyAsc.status, 200);
  assert.deepEqual(json(legacyAsc).items.map((e) => e.sequence), [3, 4]);
  assert.equal((await north.history(`order=desc&limit=2&cursor=${c(legacy)}`)).status, 400);
  // South's own descending history never contains north events.
  const southItems = (await pageAll(south.history, "order=desc&limit=100")).flatMap((p) => p.items);
  assert.ok(southItems.length >= 40 && southItems.every((e) => e.clinicId === "south" || e.clinicProvenance === "unbound_legacy"));
  assert.ok(!southItems.some((e) => e.clinicId === "north"), "no north events on the south deployment");

  const events = await createStore({ patientsPath: north.temp.patientsPath, visitsPath: north.temp.visitsPath }).listAuditEvents({ limit: 1000 });
  assert.ok(events.filter((e) => e.action === "request_rejected" && e.metadata.status === 400).length >= 6, "refusals are durably recorded");
});

test("NH-037 integration: export keeps ascending sequence order and refuses an order parameter", async (t) => {
  const { temp, exporter, history } = await clinicApp(t);
  await seedAuditRows(temp, Array.from({ length: 12 }, () => ({ input: { actor: systemActor(), action: "seed.read", outcome: "success" }, now: SAME_TIME })));
  assert.equal(json(await history("order=desc&limit=5")).items[0].action !== undefined, true);
  const exported = await exporter("format=json");
  assert.equal(exported.status, 200);
  const sequences = json(exported).events.map((e) => e.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), "export is in ascending sequence order");
  const csv = await exporter("format=csv&action=seed.read");
  const csvSequences = csv.body.trim().split("\r\n").slice(1).map((line) => Number(JSON.parse(line.split(",")[0])));
  assert.deepEqual(csvSequences, [...csvSequences].sort((a, b) => a - b));
  for (const order of ["desc", "asc"]) {
    const refused = await exporter(`format=json&order=${order}`);
    assert.equal(refused.status, 400, `export order=${order} is unsupported`);
  }
});
