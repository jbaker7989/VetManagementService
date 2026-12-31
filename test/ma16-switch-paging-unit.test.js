// #261 unit: the state pager reads every row by keyset cursor, however small the adapter's page cap, and fails closed
// when an adapter ignores the cursor.
import test from "node:test";
import assert from "node:assert/strict";
import { eachStateRow } from "../lib/storage/statePages.js";

const fakeTx = (rows, { cap = 2, ignoreCursor = false } = {}) => ({
  calls: [],
  async listState(table, { owner, limit, afterSeq }) {
    this.calls.push({ table, owner, limit, afterSeq });
    const after = ignoreCursor ? 0 : afterSeq;
    return rows.filter((row) => row.owner === owner && row.seq > after).slice(0, Math.min(limit, cap)).map((row) => ({ ...row }));
  },
});

test("#261 unit: eachStateRow visits every row across capped pages and stops on an empty page", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: `j${i}`, seq: i + 1, owner: i === 3 ? "done" : "open", data: {} }));
  const tx = fakeTx(rows, { cap: 2 });
  const seen = [];
  await eachStateRow(tx, "agent_jobs", { owner: "open", now: 5, pageSize: 10_000 }, async (row) => { seen.push(row.id); });
  assert.deepEqual(seen, ["j0", "j1", "j2", "j4", "j5", "j6"], "a cap below the requested page never ends the walk early");
  assert.deepEqual(tx.calls.map((c) => c.afterSeq), [0, 2, 5, 7]);
});

test("#261 unit: eachStateRow fails closed when an adapter returns no cursor or does not advance", async () => {
  const noSeq = { async listState() { return [{ id: "a", owner: "open", data: {} }]; } };
  await assert.rejects(eachStateRow(noSeq, "agent_jobs", { owner: "open" }, async () => {}), /cursor/);
  const rows = [{ id: "a", seq: 1, owner: "open", data: {} }, { id: "b", seq: 2, owner: "open", data: {} }];
  await assert.rejects(eachStateRow(fakeTx(rows, { ignoreCursor: true }), "agent_jobs", { owner: "open" }, async () => {}), /cursor/);
});

test("#261 unit: an empty listing and an exact final page stop after one empty response", async () => {
  for (const size of [0, 4]) {
    const rows = Array.from({ length: size }, (_, i) => ({ seq: i + 1, owner: "open" }));
    const tx = fakeTx(rows);
    const seen = [];
    await eachStateRow(tx, "agent_jobs", { owner: "open", pageSize: 2 }, (row) => seen.push(row.seq));
    assert.deepEqual(seen, rows.map((row) => row.seq));
    assert.deepEqual(tx.calls.map(({ limit, afterSeq }) => [limit, afterSeq]), size ? [[2, 0], [2, 2], [2, 4]] : [[2, 0]]);
  }
});
