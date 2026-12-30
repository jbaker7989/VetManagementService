// #261: every row of a durable-state listing, read page by page on the adapter's keyset cursor (listState afterSeq)
// inside the caller's transaction. A page shorter than asked for is not the end (adapters cap pages at MAX_EVENT_PAGE);
// only an empty page is. An adapter that returns no cursor, or one that does not advance, fails the transaction instead
// of silently leaving rows unvisited.
export async function eachStateRow(t, table, { owner, now = null, pageSize = 1000 } = {}, visit) {
  let cursor = 0;
  for (;;) {
    const page = await t.listState(table, { now, owner, limit: pageSize, afterSeq: cursor });
    if (!page.length) return;
    for (const row of page) {
      if (!Number.isSafeInteger(row.seq) || row.seq <= cursor) throw new Error("Durable state listing did not advance its cursor");
      cursor = row.seq;
      await visit(row);
    }
  }
}
