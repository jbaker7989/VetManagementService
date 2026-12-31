import assert from "node:assert/strict";
import test from "node:test";
import { claimJob } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createDurableState } from "../lib/durableState.js";

const TIME = 1_800_000_000_000;
const CAP = 10_000;
const job = (seq, status = "held", nextAt = TIME) => ({
  seq, id: `job-${seq}`, owner: "open", expiresAt: TIME + 60_000,
  data: { status, nextAt, queuedAt: TIME, attempts: 0 },
});

function controlled(rows, { cap = CAP, alterPage = (page) => page } = {}) {
  let clockReads = 0;
  const requests = [];
  const writes = [];
  const tx = {
    now: async () => TIME + clockReads++,
    listState: async (table, options) => {
      assert.equal(table, JOBS_TABLE);
      const page = rows.filter((row) => row.seq > (options.afterSeq ?? 0)).slice(0, Math.min(cap, options.limit ?? CAP));
      requests.push({ ...options, count: page.length, last: page.at(-1)?.seq });
      return alterPage(page, requests.length);
    },
    updateState: async (table, id, data) => {
      assert.equal(table, JOBS_TABLE);
      writes.push({ id, data });
      return true;
    },
  };
  const state = createDurableState({
    authority: { clockSource: "database", read: () => assert.fail("claim must use the authority writer"), write: (fn) => fn(tx) },
    now: () => assert.fail("the database clock decides"),
  });
  const seen = [];
  const claim = () => state.claim(JOBS_TABLE, "open", (data, at) => {
    seen.push(at);
    return claimJob(data, at, 1000);
  });
  return { claim, requests, writes, seen, clockReads: () => clockReads };
}

function checkPages(requests) {
  assert.ok(requests.every(({ limit, count, now, owner }) =>
    limit === 1000 && count <= limit && now === TIME && owner === "open"));
  assert.deepEqual(requests.map(({ afterSeq }) => afterSeq), [0, ...requests.slice(0, -1).map(({ last }) => last)]);
}

test("#340 unit AC1/AC2/AC5: claim row 10,001 with one clock and preserve first eligible order", async (t) => {
  const backlog = Array.from({ length: CAP }, (_, index) => index % 2 ? job(index + 1, "queued", TIME + 1) : job(index + 1));
  const f = controlled([...backlog, job(CAP + 1, "queued"), job(CAP + 2, "queued")]);
  const claim = await f.claim();
  assert.equal(claim?.id, "job-10001", "the first due job is beyond the capped page");
  assert.equal(claim.now, TIME);
  assert.equal(claim.data.leaseUntil, TIME + 1000);
  assert.equal(Object.hasOwn(claim, "seq"), false, "the adapter cursor stays internal");
  assert.deepEqual(f.writes, [{ id: claim.id, data: claim.data }]);
  assert.equal(f.clockReads(), 1);
  assert.equal(f.seen.length, CAP + 1);
  assert.ok(f.seen.every((at) => at === TIME));
  checkPages(f.requests);
  t.diagnostic(`Claimed ${claim.id}; returned page sizes ${f.requests.map((page) => page.count)}`);
});

test("#340 unit AC1/AC5: short capped page still advances to the first due row", async () => {
  const f = controlled([job(5), job(8, "queued"), job(10, "queued")], { cap: 1 });
  assert.equal((await f.claim())?.id, "job-8");
  assert.deepEqual(f.requests.map(({ count }) => count), [1, 1]);
  checkPages(f.requests);
});

for (const count of [0, 1000, CAP]) {
  test(`#340 unit AC1/AC5: empty-page termination after ${count} held rows`, async () => {
    const f = controlled(Array.from({ length: count }, (_, index) => job(index + 1)));
    assert.equal(await f.claim(), null);
    assert.deepEqual(f.writes, []);
    checkPages(f.requests);
    assert.deepEqual(f.requests.map(({ count }) => count), [...Array(count / 1000).fill(1000), 0]);
  });
}

for (const [description, cursor] of [["missing", undefined], ["unsafe", Number.MAX_SAFE_INTEGER + 1], ["repeated", 1], ["backwards", 0]]) {
  test(`#340 unit AC1/AC5: reject a ${description} cursor before updating a due row`, async () => {
    const f = controlled([job(1), job(2, "queued")], {
      cap: 1,
      alterPage: (page, call) => call === 2 ? [{ ...page[0], seq: cursor }] : page,
    });
    await assert.rejects(f.claim(), /Durable state listing did not advance its cursor/);
    assert.deepEqual(f.writes, []);
  });
}
