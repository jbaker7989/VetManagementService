// #140: snapshots live in the clinic database. Tests that used to read backups/snapshot-*.json read the listed
// snapshots and their bodies through the store's backups instead. Synthetic fixtures only.
export async function snapshotContents(store) {
  const listed = await store.backups.listSnapshots();
  return Promise.all(listed.map(async (entry) => ({ ...entry, contents: await store.backups.readSnapshot(entry.id) })));
}
