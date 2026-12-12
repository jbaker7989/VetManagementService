// #16 follow-up: the API returns at most 100 rows per response (one durable audit scope),
// so the UI must follow every advertised page instead of silently showing the first 100.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { collectPages, MAX_PAGES } from "../public/paging.js";

const page = (rows, { next, total } = {}) => new Response(JSON.stringify(rows), {
  headers: { "Content-Type": "application/json", ...(total !== undefined ? { "X-Total-Count": String(total) } : {}), ...(next !== undefined ? { "X-Next-Offset": String(next) } : {}) },
});
const rows = (from, to) => Array.from({ length: to - from }, (_, i) => ({ id: `p-${from + i + 1}` }));

test("AUD-016 UI unit: collectPages follows every advertised page and refuses silent truncation", async () => {
  const requested = [];
  const all = await collectPages(page(rows(0, 100), { next: 100, total: 205 }), async (offset) => {
    requested.push(offset);
    return offset === 100 ? page(rows(100, 200), { next: 200, total: 205 }) : page(rows(200, 205), { total: 205 });
  });
  assert.deepEqual(requested, [100, 200]);
  assert.equal(all.length, 205);
  assert.equal(all.at(-1).id, "p-205");

  assert.deepEqual(await collectPages(page([{ id: "only" }]), async () => assert.fail("no next page advertised")), [{ id: "only" }],
    "legacy single responses without paging headers still work");

  await assert.rejects(collectPages(page(rows(0, 100), { next: 100, total: 150 }), async () => page([], { total: 150 })),
    /incomplete/i, "fewer rows than the advertised total is an error, not a shorter list");
  await assert.rejects(collectPages(page(rows(0, 100), { next: 100, total: 300 }), async () => page(rows(100, 200), { next: 50, total: 300 })),
    /offset/i, "a non-advancing offset cannot loop");
  await assert.rejects(collectPages(page(rows(0, 100), { next: "abc", total: 300 }), async () => page([])), /offset/i);
  await assert.rejects(collectPages(page(rows(0, 100), { next: 100, total: 300 }), async () => new Response("{}", { status: 503 })),
    /failed/i, "a failed later page fails the whole load");
  await assert.rejects(collectPages(page({ not: "an array" }), async () => page([])), /list/i);
  let calls = 0;
  await assert.rejects(collectPages(page([{ id: 0 }], { next: 1 }), async (offset) => { calls++; return page([{ id: offset }], { next: offset + 1 }); }),
    /too many pages/i);
  assert.equal(calls, MAX_PAGES - 1, "page following is bounded");
});

test("AUD-016 UI wiring: patient, visit, roster and review-queue loads use the paging helper", async () => {
  const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(source, /^import \{[^}]*collectPages[^}]*\} from "\.\/paging\.js";$/m);
  const refresh = source.slice(source.indexOf("async function refreshPatients("), source.indexOf("\n}\n", source.indexOf("async function refreshPatients(")));
  for (const url of ["/api/patients", "/api/visits", "/api/veterinarians"]) assert.match(refresh, new RegExp(`fetchAll\\("${url}"\\)`));
  const review = source.slice(source.indexOf("async function loadReviewQueue("), source.indexOf("\n}\n", source.indexOf("async function loadReviewQueue(")));
  assert.match(review, /collectPages\(res, \(offset\) => fetchReviewQueue\(requestSession, offset\)\)/);
});
