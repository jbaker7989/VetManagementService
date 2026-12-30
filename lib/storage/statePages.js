// Read a durable-state listing in sequence order inside the caller's transaction. A short page may be capped;
// only an empty page means exhaustion. A missing or non-advancing cursor fails the transaction.
export async function* stateRows(t, table, { owner, now = null, pageSize = 1000 } = {}) {
  let cursor = 0;
  for (;;) {
    const page = await t.listState(table, { now, owner, limit: pageSize, afterSeq: cursor });
    if (!page.length) return;
    for (const row of page) {
      if (!Number.isSafeInteger(row.seq) || row.seq <= cursor) throw new Error("Durable state listing did not advance its cursor");
      cursor = row.seq;
      yield row;
    }
  }
}

// #261: switch transactions visit every row. #340 claims stop the iterator after the first eligible row.
export async function eachStateRow(t, table, options, visit) {
  for await (const row of stateRows(t, table, options)) await visit(row);
}
