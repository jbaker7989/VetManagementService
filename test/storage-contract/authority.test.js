import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTHORITY_TX_METHODS } from '../../lib/storage/authorityPort.js';
import { setImmediate as tick } from 'node:timers/promises';

const stamp = '2026-12-24T12:00:00.000Z';
const event = (n) => ({ eventId: `e${n}`, requestId: `r${n}`, action: n % 2 ? 'odd' : 'even', timestamp: stamp });
const agent = (n, prevHash = 'genesis') => ({ messageId: `m${n}`, conversationId: 'c1', runId: 'run', fromAgent: 'a', toAgent: 'b', kind: 'request', content: 'synthetic', initiator: { type: 'system', id: 'test' }, createdAt: stamp, eventId: `e${n}`, prevHash, hash: `agent-${n}` });
const controlled = (n, prev_hash = 'genesis') => ({ entry_id: `cs${n}`, visit_id: 'v1', patient_id: 'p1', drug_name: 'synthetic', fda_reference: null, schedule: 'III', quantity: 2, units: 'mL', prescribed_by: 'Test Vet', dea_registration: 'AN1234563', prescribed_at: stamp, approved_by: 'vet', event_id: `e${n}`, prev_hash, hash: `controlled-${n}` });
const conversation = (seq, outcome = 'pending') => ({ conversationId: 'c1', runId: 'run', fromAgent: 'a', toAgent: 'b', patientId: 'p1', visitId: 'v1', initiator: { type: 'system', id: 'test' }, outcome, startedAt: stamp, lastSeq: seq });
const snapshotRow = (id, createdAt = stamp, trigger = 'scheduled') => ({ id, createdAt, trigger, patients: 1, visits: 2, clinicId: 'north', sha256: 'a'.repeat(64), body: Buffer.from([0x1f, 0x8b, 0, 255, id.length]) });
const alertRow = (alert = 'archive_backlog') => ({ alert, severity: 'warning', clinicId: 'north', at: stamp, details: { pendingEvents: 3 }, delivery: 'pending' });
// #138 roster and versioned catalog rows.
const vetRow = (revision = 1, extra = {}) => ({ id: 'vet-1', clinicId: 'north', name: 'Dr. Synthetic', specialty: null, staffId: null, deaRegistration: null, deaExpiresAt: null, active: true, revision, createdAt: stamp, updatedAt: stamp, ...extra });
const catalogRow = (catalogVersion = '2027-01') => ({ catalogVersion, manifestHash: 'b'.repeat(64), manifest: { catalogVersion }, artifacts: { 'a.json': { sha256: 'c'.repeat(64), bytes: 1 } },
  diff: null, contentMeta: { schemaVersion: 1 }, loadedAt: stamp,
  drugs: [{ cfr: '21 CFR 520.1', name: 'Synthetic' }], controlledNames: [{ name: 'synthozine', schedule: 'III', citation: '21 CFR 1308.13(c)(1)', kind: 'generic' }],
  extraLabel: ['gabapentin'], exclusions: ['glucose'] });
const flag = { id: 'f1', catalogVersion: 'v1', patientId: 'p1', visitId: 'v1', medicationIndex: 0, cfr: '1', change: 'changed', confidence: 'high', prescribedBy: 'Test Vet', createdAt: stamp };

// Add an adapter by invoking this once with its factory; assertions never depend on SQLite.
// factory(t) provides authority, make() (reopen the same durable data), makeStore()
// (normal domain entry point over that authority), and rejectMutation(table, verb)
// (privileged adapter-specific UPDATE/DELETE probe asserting append-only rejection).
// The factory registers fixture cleanup with t.after().
export function authorityContract(name, factory) {
  const contract = (title, work) => test(`${name} contract: ${title}`, { timeout: 5000 }, async t => work((await factory(t)), t));

  contract('meta clinic_id is write-once', async ({ authority, make }) => {
    await authority.write(async tx => { await tx.setMeta('clinic_id', 'north'); });
    await authority.write(async tx => { await tx.setMeta('clinic_id', 'north'); });
    await assert.rejects(authority.write(async tx => { await tx.setMeta('clinic_id', 'south'); }));
    assert.equal(await authority.read(async tx => await tx.getMeta('clinic_id')), 'north');
    await authority.close();
    const reopened = make();
    try { assert.equal(await reopened.read(async tx => await tx.getMeta('clinic_id')), 'north'); }
    finally { await reopened.close(); }
  });

  contract('#343 agent hop readiness agrees across the authority and its transactions', async ({ authority }) => {
    const readiness = tx => tx.agentHopWritesReady();
    // PostgreSQL contract fixtures start activated. SQLite has no rollout gate.
    assert.equal(await authority.read(readiness), true);
    assert.equal(await authority.write(readiness), true);
    assert.equal(await authority.agentHopWritesReady(), true);
  });

  contract('every transaction operation returns a promise', async ({ authority }) => {
    await authority.write(async tx => {
      const calls = {
        listRecords: ['patients'], getRecord: ['patients', 'p'], putRecord: ['patients', { id: 'p' }], deleteRecord: ['patients', 'absent'], replaceCollection: ['visits', []],
        insertRevision: [{ revisionId: 'rev', kind: 'change', entry: {} }], findRevision: ['rev'], listRevisions: [], listRecordRevisions: [{ collection: 'visits', recordId: 'v', kind: 'change' }], maxRevisionSeq: [], latestRevisionSeq: ['patients', 'p'],
        insertEvent: [event(1), 'fp'], findEventByRequest: ['r1', 'odd'], getEvent: ['e1'], listEvents: [], eventStats: [],
        getRequest: ['r1'], putRequest: [{ requestId: 'r1', fingerprint: 'fp', result: {}, eventId: 'e1', createdAt: stamp }],
        getLease: ['run', 'key'], putLease: [{ kind: 'run', key: 'key', owner: 'a', fence: 1, expiresAt: 1, state: 'held' }], listLeases: [{ kind: 'run', state: 'held', expiresAtOrBefore: 2 }],
        getImportRow: ['row'], putImportRow: [{ rowKey: 'row', payloadHash: 'fp', eventId: 'e1', batchId: 'batch', sourceRef: 'synthetic', importedAt: stamp }], importRowCount: [],
        agentHopWritesReady: [], insertAgentMessage: [agent(1)], lastAgentMessageHash: [], listAgentMessages: [],
        listFilteredAgentMessages: [{ filters: { agent: 'a' } }], agentConversationContext: ['run'],
        upsertAgentConversation: [conversation(1)], agentConversationsNeedRebuild: [], listAgentConversations: [],
        insertControlledSubstance: [controlled(1)], lastControlledSubstanceHash: [], listControlledSubstances: [], findControlledSubstances: [['cs1']],
        insertCatalogFlag: [flag], listCatalogFlags: [], hasCatalogFlagAck: ['f1', 'vet'], insertCatalogFlagAck: [{ flagId: 'f1', actorId: 'vet', createdAt: stamp }],
        getMeta: ['key'], setMeta: ['key', 'value'], quickCheck: [],
        // #140 snapshots, archive checkpoints and the alerts outbox.
        insertSnapshot: [snapshotRow('s1')], listSnapshots: [], getSnapshot: ['s1'], quarantineSnapshot: ['s1'], deleteSnapshot: ['s1'],
        insertPhotoBlob: ['north', { sha256: 'b'.repeat(64), bytes: Buffer.from([1]), size: 1, mimeType: 'image/webp', width: 1, height: 1 }],
        getPhotoBlob: ['north', 'b'.repeat(64)],
        insertPhotoAttachment: ['north', { id: 'photo', patientId: 'p', visitId: null, mainHash: 'b'.repeat(64), thumbnailHash: 'b'.repeat(64), addedBy: 'staff', addedAt: stamp, addedEventId: 'e1' }],
        setPhotoAttachmentActive: ['north', 'photo', true], getPhotoAttachment: ['north', 'photo'], listPhotoAttachments: ['north'],
        getArchiveCheckpoint: ['audit', 'north'], putArchiveCheckpoint: [{ scope: 'audit', clinicId: 'north', state: { lastSequence: 0 }, updatedAt: stamp }],
        putArchivePendingBody: [{ scope: 'audit', clinicId: 'north', body: null, sha256: null, updatedAt: stamp }],
        insertAlert: [alertRow()], listAlerts: [], updateAlertDelivery: [1, { delivery: 'delivered', attempts: 1, lastAttemptAt: stamp }],
        // #139 durable session and workflow state
        putState: ['chat_sessions', { id: 's', owner: 'browser', data: {}, expiresAt: 1 }], getState: ['chat_sessions', 's'],
        updateState: ['chat_sessions', 's', {}], takeState: ['chat_sessions', 's'], listState: ['chat_sessions'], countState: ['chat_sessions'],
        deleteState: ['chat_sessions', 's'], takeExpiredState: ['pending_approvals', { now: 1 }], sweepState: [{ now: 1 }],
        hitRateWindow: [{ key: 'k', windowMs: 10, now: 1 }],
        // #186 OBS-01 metrics aggregate
        stateStats: ['agent_jobs', { now: 1, groupBy: 'status' }],
        // #178 HA-02 (K2) transaction time
        now: [],
        // #138 roster and versioned catalog
        listVeterinarians: [], getVeterinarian: ['vet-1'], insertVeterinarian: [vetRow()], updateVeterinarian: [vetRow(2), { expectedRevision: 1 }],
        getCatalogVersion: ['2027-01'], listCatalogVersions: [], insertCatalogVersion: [catalogRow()], getCatalogContent: ['2027-01'],
        getActiveCatalog: [], setActiveCatalog: [{ catalogVersion: '2027-01', activatedAt: stamp, activatedBy: 'system:catalog', previousVersion: null, eventId: 'e1' }],
        listCatalogActivations: [],
      };
      assert.deepEqual([...AUTHORITY_TX_METHODS].sort(), Object.keys(calls).sort(), 'declared port inventory must be covered');
      assert.deepEqual(Object.keys(tx).sort(), Object.keys(calls).sort(), 'add contract coverage for each new port operation');
      for (const [op, args] of Object.entries(calls)) {
        const result = tx[op](...args);
        assert.equal(typeof result?.then, 'function', `${op} must return a promise`);
        await result;
      }
    });
  });

  contract('#138 roster rows: optimistic revision, active filter left to callers, ids immutable, reopen keeps them', async ({ authority, make }) => {
    await authority.write(async tx => { await tx.insertVeterinarian(vetRow()); await tx.insertVeterinarian(vetRow(1, { id: 'vet-2', staffId: 's2', active: false })); });
    await assert.rejects(authority.write(async tx => { await tx.insertVeterinarian(vetRow(1, { id: 'vet-3', staffId: 's2' })); }), 'staffId is unique');
    assert.equal(await authority.write(async tx => await tx.updateVeterinarian(vetRow(2, { name: 'Dr. Edited' }), { expectedRevision: 1 })), true);
    assert.equal(await authority.write(async tx => await tx.updateVeterinarian(vetRow(3, { name: 'Dr. Stale' }), { expectedRevision: 1 })), false, 'stale revision');
    const listed = await authority.read(async tx => await tx.listVeterinarians());
    assert.deepEqual(listed.map(vet => [vet.id, vet.name, vet.active, vet.revision]), [['vet-1', 'Dr. Edited', true, 2], ['vet-2', 'Dr. Synthetic', false, 1]]);
    assert.equal(await authority.read(async tx => await tx.getVeterinarian('absent')), null);
    await authority.close();
    const reopened = make();
    try { assert.equal((await reopened.read(async tx => await tx.getVeterinarian('vet-1'))).name, 'Dr. Edited'); }
    finally { await reopened.close(); }
  });

  contract('#138 catalog versions: children load with the version, the active pointer moves, activations append', async ({ authority }) => {
    await authority.write(async tx => { await tx.insertCatalogVersion(catalogRow('2027-01')); await tx.insertCatalogVersion(catalogRow('2027-02')); });
    await assert.rejects(authority.write(async tx => { await tx.insertCatalogVersion(catalogRow('2027-01')); }), 'a version loads once');
    const meta = await authority.read(async tx => await tx.getCatalogVersion('2027-01'));
    assert.deepEqual([meta.catalogVersion, meta.manifestHash, meta.drugCount, meta.manifest.catalogVersion], ['2027-01', 'b'.repeat(64), 1, '2027-01']);
    assert.deepEqual(await authority.read(async tx => await tx.getCatalogContent('2027-01')), {
      drugs: [{ cfr: '21 CFR 520.1', name: 'Synthetic' }], controlledNames: [{ name: 'synthozine', schedule: 'III', citation: '21 CFR 1308.13(c)(1)', kind: 'generic' }],
      extraLabel: ['gabapentin'], exclusions: ['glucose'] });
    assert.equal(await authority.read(async tx => await tx.getCatalogContent('2099-01')), null);
    assert.equal(await authority.read(async tx => await tx.getActiveCatalog()), null);
    const first = await authority.write(async tx => await tx.setActiveCatalog({ catalogVersion: '2027-01', activatedAt: stamp, activatedBy: 'system:catalog', previousVersion: null, eventId: 'e1' }));
    const second = await authority.write(async tx => await tx.setActiveCatalog({ catalogVersion: '2027-02', activatedAt: stamp, activatedBy: 'system:catalog', previousVersion: '2027-01', eventId: 'e2' }));
    assert.equal(second, first + 1);
    await assert.rejects(authority.write(async tx => { await tx.setActiveCatalog({ catalogVersion: '2099-01', activatedAt: stamp, activatedBy: 'x', previousVersion: null, eventId: 'e3' }); }), 'unknown version');
    assert.equal((await authority.read(async tx => await tx.getActiveCatalog())).catalogVersion, '2027-02');
    assert.deepEqual((await authority.read(async tx => await tx.listCatalogActivations())).map(row => [row.catalogVersion, row.previousVersion]), [['2027-01', null], ['2027-02', '2027-01']]);
    assert.deepEqual((await authority.read(async tx => await tx.listCatalogVersions())).map(row => row.catalogVersion), ['2027-01', '2027-02']);
  });

  contract('the agent conversation index upserts by conversation, filters and pages newest first', async ({ authority }) => {
    await authority.write(async tx => {
      assert.equal(await tx.agentConversationsNeedRebuild(), false, 'an empty log needs no rebuild');
      await tx.insertAgentMessage(agent(1));
      assert.equal(await tx.agentConversationsNeedRebuild(), true, 'messages without an index need a rebuild');
      await tx.upsertAgentConversation(conversation(1));
      await tx.upsertAgentConversation({ ...conversation(2, 'success'), patientId: 'other', startedAt: '2027-01-01T00:00:00.000Z' });
      assert.equal(await tx.agentConversationsNeedRebuild(), false);
      assert.deepEqual(await tx.agentConversationContext(null), {}, 'no run, no context');
    });
    await authority.read(async tx => {
      const [row] = await tx.listAgentConversations();
      // A later message updates only the outcome and last sequence; the first message fixes the rest.
      assert.equal(row.outcome, 'success');
      assert.equal(row.lastSeq, 2);
      assert.equal(row.patientId, 'p1');
      assert.equal(row.startedAt, stamp);
      assert.equal((await tx.listAgentConversations({ filters: { patientId: 'p1' } })).length, 1);
      assert.equal((await tx.listAgentConversations({ filters: { patientId: 'absent' } })).length, 0);
      assert.equal((await tx.listAgentConversations({ before: { startedAt: stamp, conversationId: 'c1' } })).length, 0);
      assert.equal((await tx.listFilteredAgentMessages({ filters: { agent: 'b' } })).length, 1);
      assert.equal((await tx.listFilteredAgentMessages({ filters: { agent: 'nobody' } })).length, 0);
    });
  });

  contract('rollback on synchronous throw and throw after await, with atomic success', async ({ authority }) => {
    await assert.rejects(authority.write(() => { throw new Error('abort work'); }), /abort work/);
    for (const delayed of [false, true]) {
      await assert.rejects(authority.write(async tx => {
        await tx.putRecord('patients', { id: 'p1' });
        await tx.insertEvent(event(1), 'fp');
        await tx.putRequest({ requestId: 'r1', fingerprint: 'fp', result: {}, eventId: 'e1', createdAt: stamp });
        if (delayed) await tick();
        throw new Error('abort work');
      }), /abort work/);
      await authority.read(async tx => {
        assert.equal(await tx.getRecord('patients', 'p1'), null);
        assert.equal(await tx.getEvent('e1'), undefined);
        assert.equal(await tx.getRequest('r1'), null);
      });
    }
    await authority.write(async tx => { await tx.putRecord('patients', { id: 'p1' }); await tick(); await tx.insertEvent(event(1), 'fp'); });
    assert.equal((await authority.read(async tx => await tx.getRecord('patients', 'p1'))).id, 'p1');
  });

  contract('concurrent writes and a read cannot interleave across awaits', async ({ authority }) => {
    const order = [];
    let release, started;
    const gate = new Promise(resolve => { release = resolve; });
    const entered = new Promise(resolve => { started = resolve; });
    const first = authority.write(async tx => { order.push('first-start'); await tx.setMeta('counter', 1); started(); await gate; order.push('first-end'); });
    await entered;
    const second = authority.write(async tx => { order.push('second'); assert.equal(await tx.getMeta('counter'), '1'); await tx.setMeta('counter', 2); });
    const read = authority.read(async tx => { order.push('read'); return await tx.getMeta('counter'); });
    await tick();
    assert.deepEqual(order, ['first-start']);
    release();
    await Promise.all([first, second]);
    assert.equal(await read, '2');
    assert.deepEqual(order, ['first-start', 'first-end', 'second', 'read']);
  });

  contract('nested authority writes fail promptly rather than deadlock', async ({ authority }) => {
    for (const nested of [() => authority.write(async () => {}), () => authority.read(async () => {}), () => authority.probeWrite(), () => authority.close()]) {
      await assert.rejects(authority.write(async tx => { await tx.setMeta('nested', 'no'); await nested(); }), /nested.*authority|nested.*transaction/i);
    }
    assert.equal(await authority.read(async tx => await tx.getMeta('nested')), null);
  });

  contract('transaction handles cannot execute after callback completion', async ({ authority }) => {
    let leaked;
    await authority.write(async tx => { leaked = tx; });
    await assert.rejects(leaked.setMeta('escaped', 'no'), /transaction.*(closed|active|finished)/i);
    assert.equal(await authority.read(async tx => await tx.getMeta('escaped')), null);
  });

  contract('records, revisions, metadata, import ledger and write probe', async ({ authority }) => {
    await authority.write(async tx => {
      await tx.replaceCollection('patients', [{ id: 'b' }, { id: 'a' }]);
      await tx.putRecord('patients', { id: 'b', name: 'updated' });
      await tx.putRecord('patients', { id: 'c' });
      await tx.deleteRecord('patients', 'a');
      assert.deepEqual(await tx.listRecords('patients'), [{ id: 'b', name: 'updated' }, { id: 'c' }]);
      assert.equal(await tx.insertRevision({ revisionId: 'rev', kind: 'change', entry: { id: 'entry' } }), 1);
      await tx.insertRevision({ revisionId: 'other', kind: 'legacy', entry: {} });
      assert.equal((await tx.findRevision('rev', ['change'])).entry.id, 'entry');
      assert.equal(await tx.findRevision('rev', ['legacy']), null);
      assert.equal((await tx.listRevisions({ afterSeq: 1 })).length, 1);
      assert.equal(await tx.maxRevisionSeq(), 2);
      // #151: the latest revision sequence of one record (0 when it has none), unmoved by other records' revisions.
      assert.equal(await tx.latestRevisionSeq('patients', 'b'), 0);
      assert.equal(await tx.insertRevision({ revisionId: 'b1', kind: 'change', collection: 'patients', recordId: 'b', entry: {} }), 3);
      await tx.insertRevision({ revisionId: 'c1', kind: 'change', collection: 'patients', recordId: 'c', entry: {} });
      await tx.insertRevision({ revisionId: 'vb', kind: 'change', collection: 'visits', recordId: 'b', entry: {} });
      assert.equal(await tx.latestRevisionSeq('patients', 'b'), 3);
      await tx.insertRevision({ revisionId: 'b2', kind: 'revert', collection: 'patients', recordId: 'b', entry: {} });
      assert.equal(await tx.latestRevisionSeq('patients', 'b'), 6);
      assert.equal(await tx.latestRevisionSeq('visits', 'b'), 5);
      // A whole-state restore replaces every record, so it moves every record's sequence; a legacy row does not.
      await tx.insertRevision({ revisionId: 'restore', kind: 'restore', entry: {} });
      await tx.insertRevision({ revisionId: 'legacy-null', kind: 'legacy', entry: {} });
      assert.equal(await tx.latestRevisionSeq('patients', 'b'), 7);
      assert.equal(await tx.latestRevisionSeq('visits', 'absent'), 7);
      // #196: one record's revisions of one kind, in seq order, paged by afterSeq and limit.
      await tx.insertRevision({ revisionId: 'b3', kind: 'change', collection: 'patients', recordId: 'b', entry: { n: 3 } });
      assert.deepEqual((await tx.listRecordRevisions({ collection: 'patients', recordId: 'b', kind: 'change' })).map((r) => r.revisionId), ['b1', 'b3']);
      assert.deepEqual((await tx.listRecordRevisions({ collection: 'patients', recordId: 'b', kind: 'change', limit: 1 })).map((r) => r.seq), [3]);
      assert.deepEqual((await tx.listRecordRevisions({ collection: 'patients', recordId: 'b', kind: 'change', afterSeq: 3 }))[0].entry, { n: 3 });
      assert.deepEqual(await tx.listRecordRevisions({ collection: 'visits', recordId: 'absent', kind: 'change' }), []);
      await tx.setMeta('custom', 'one'); await tx.setMeta('custom', 'two');
      assert.equal(await tx.getMeta('custom'), 'two');
      await tx.putImportRow({ rowKey: 'row', payloadHash: 'fp', eventId: 'e1', batchId: 'batch', sourceRef: 'synthetic', importedAt: stamp });
      assert.deepEqual(await tx.getImportRow('row'), { payloadHash: 'fp', eventId: 'e1' });
      assert.equal(await tx.importRowCount(), 1);
      await tx.quickCheck();
    });
    await authority.probeWrite();
    assert.equal(await authority.read(async tx => await tx.getMeta('write_probe')), null);
  });

  contract('request uniqueness and idempotency lookup; event order, filters and both paging directions', async ({ authority }) => {
    await authority.write(async tx => {
      for (let n = 1; n <= 5; n++) assert.equal((await tx.insertEvent(event(n), `fp${n}`)).sequence, n);
      await tx.putRequest({ requestId: 'r1', fingerprint: 'fp1', result: { id: 'p1' }, eventId: 'e1', createdAt: stamp });
      assert.deepEqual(await tx.getRequest('r1'), { fingerprint: 'fp1', result: { id: 'p1' }, eventId: 'e1' });
      assert.deepEqual(await tx.findEventByRequest('r1', 'odd'), { fingerprint: 'fp1', event: { ...event(1), sequence: 1 } });
      assert.equal(await tx.findEventByRequest('r1', 'even'), null);
      assert.deepEqual(await tx.getEvent('e1'), { ...event(1), sequence: 1 });
      assert.deepEqual(await tx.eventStats(), { eventCount: 5, lastSequence: 5 });
      assert.deepEqual((await tx.listEvents({ limit: 2 })).map(e => e.sequence), [1, 2]);
      assert.deepEqual((await tx.listEvents({ afterSequence: 2, limit: 2 })).map(e => e.sequence), [3, 4]);
      assert.deepEqual((await tx.listEvents({ order: 'desc', throughSequence: 5, limit: 2 })).map(e => e.sequence), [5, 4]);
      assert.deepEqual((await tx.listEvents({ order: 'desc', throughSequence: 3, afterSequence: 1, limit: 2 })).map(e => e.sequence), [3, 2]);
      assert.deepEqual((await tx.listEvents({ action: 'odd' })).map(e => e.sequence), [1, 3, 5]);
      assert.equal((await tx.listEvents({ requestId: 'r2' })).length, 1);
    });
    await assert.rejects(authority.write(async tx => await tx.putRequest({ requestId: 'r1', fingerprint: 'changed', result: {}, eventId: 'e1', createdAt: stamp })));
    assert.equal((await authority.read(async tx => await tx.getRequest('r1'))).fingerprint, 'fp1');
  });

  contract('concurrent idempotent requests recheck under the write lock and replay one result', async ({ authority }) => {
    const retry = () => authority.write(async tx => {
      const prior = await tx.getRequest('retry');
      if (prior) return prior.result;
      await tick();
      const committed = await tx.insertEvent({ ...event(1), requestId: 'retry' }, 'same-input');
      const result = { recordId: 'p1', sequence: committed.sequence };
      await tx.putRequest({ requestId: 'retry', fingerprint: 'same-input', result, eventId: committed.eventId, createdAt: stamp });
      return result;
    });
    const results = await Promise.all([retry(), retry(), retry()]);
    assert.deepEqual(results, Array(3).fill({ recordId: 'p1', sequence: 1 }));
    assert.deepEqual(await authority.read(async tx => await tx.eventStats()), { eventCount: 1, lastSequence: 1 });
  });

  contract('leases preserve owner, fencing token, expiry, state and bounded ordering', async ({ authority }) => {
    await authority.write(async tx => {
      assert.equal(await tx.getLease('run', 'a'), null);
      const lease = { kind: 'run', key: 'a', owner: 'old', fence: 1, expiresAt: 10, state: 'held' };
      await tx.putLease(lease);
      assert.deepEqual(await tx.getLease('run', 'a'), lease);
      await tx.putLease({ ...lease, key: 'b', expiresAt: 20 });
      assert.deepEqual(await tx.listLeases({ kind: 'run', state: 'held', expiresAtOrBefore: 20, limit: 1 }), ['a']);
      await tx.putLease({ ...lease, owner: 'new', fence: 2, state: 'recovered' });
      assert.equal((await tx.getLease('run', 'a')).fence, 2);
      assert.deepEqual(await tx.listLeases({ kind: 'run', state: 'held', expiresAtOrBefore: 20 }), ['b']);
    });
  });

  contract('a recovered lease fences the old owner out of protected writes', async ({ authority, makeStore }) => {
    const store = makeStore();
    const lease = await store.leaseTransaction(async h => await h.acquire('run', 'fenced-run', 60000));
    await authority.write(async tx => { const row = await tx.getLease('run', 'fenced-run'); await tx.putLease({ ...row, expiresAt: 0 }); });
    assert.equal(await store.leaseTransaction(async h => await h.recover('run', 'fenced-run')), true);
    await assert.rejects(store.appendAuditEvent({ action: 'test.fenced', outcome: 'success' }, { lease }), error => error.code === 'LEASE_FENCED');
    await assert.rejects(store.mutatePatient({ name: 'Refused', species: 'cat' }, { requestId: 'stale-write', lease }), error => error.code === 'LEASE_FENCED');
    assert.deepEqual(await store.listPatients(), []);
    assert.deepEqual(await store.listAuditEvents(), []);
  });

  contract('both hash-chain heads advance atomically and logs page in sequence', async ({ authority }) => {
    await authority.write(async tx => {
      assert.equal(await tx.lastAgentMessageHash(), null);
      assert.equal(await tx.lastControlledSubstanceHash(), null);
      for (let n = 1; n <= 2; n++) {
        assert.equal(await tx.insertAgentMessage(agent(n, n === 1 ? 'genesis' : 'agent-1')), n);
        assert.equal(await tx.insertControlledSubstance(controlled(n, n === 1 ? 'genesis' : 'controlled-1')), n);
      }
      assert.equal(await tx.lastAgentMessageHash(), 'agent-2');
      assert.equal(await tx.lastControlledSubstanceHash(), 'controlled-2');
      assert.deepEqual((await tx.listAgentMessages({ conversationId: 'c1', afterSeq: 1, limit: 1 }))[0], { ...agent(2, 'agent-1'), seq: 2 });
      assert.deepEqual(await tx.listAgentMessages({ conversationId: 'absent' }), []);
      assert.deepEqual((await tx.listControlledSubstances({ afterSeq: 1, limit: 1 }))[0], { ...controlled(2, 'controlled-1'), seq: 2 });
      assert.deepEqual(await tx.listControlledSubstances({ prescribedBefore: stamp }), []);
      assert.equal((await tx.listControlledSubstances({ prescribedFrom: stamp })).length, 2);
      // #196: a bounded lookup by entry id, in seq order; unknown ids are absent and an oversized list is refused.
      assert.deepEqual((await tx.findControlledSubstances(['cs2', 'absent', 'cs1', 'cs2'])).map((row) => row.entry_id), ['cs1', 'cs2']);
      assert.deepEqual(await tx.findControlledSubstances([]), []);
      await assert.rejects(tx.findControlledSubstances(Array.from({ length: 501 }, (_v, n) => `x${n}`)), TypeError);
    });
    await assert.rejects(authority.write(async tx => { await tx.insertAgentMessage(agent(3)); await tx.insertControlledSubstance(controlled(3)); await tick(); throw new Error('rollback heads'); }), /rollback heads/);
    await authority.read(async tx => { assert.equal(await tx.lastAgentMessageHash(), 'agent-2'); assert.equal(await tx.lastControlledSubstanceHash(), 'controlled-2'); });
  });

  contract('catalog flags and per-actor acknowledgements persist and reject duplicates', async ({ authority }) => {
    await authority.write(async tx => {
      await tx.insertCatalogFlag(flag);
      assert.deepEqual(await tx.listCatalogFlags(), [flag]);
      assert.equal(await tx.hasCatalogFlagAck('f1', 'vet'), false);
      await tx.insertCatalogFlagAck({ flagId: 'f1', actorId: 'vet', createdAt: stamp });
      assert.equal(await tx.hasCatalogFlagAck('f1', 'vet'), true);
      assert.equal(await tx.hasCatalogFlagAck('f1', 'other'), false);
    });
    await assert.rejects(authority.write(async tx => await tx.insertCatalogFlag(flag)));
    await assert.rejects(authority.write(async tx => await tx.insertCatalogFlagAck({ flagId: 'f1', actorId: 'vet', createdAt: stamp })));
  });

  contract('every append-only table rejects UPDATE and DELETE', async fixture => {
    const { authority } = fixture;
    await authority.write(async tx => {
      await tx.insertEvent(event(1), 'fp'); await tx.insertAgentMessage(agent(1)); await tx.insertControlledSubstance(controlled(1));
      await tx.insertCatalogFlag(flag); await tx.insertCatalogFlagAck({ flagId: 'f1', actorId: 'vet', createdAt: stamp });
    });
    for (const table of ['audit_events', 'agent_messages', 'controlled_substance_log', 'catalog_flags', 'catalog_flag_acks']) {
      for (const verb of ['UPDATE', 'DELETE']) await fixture.rejectMutation(table, verb);
    }
  });

  contract('async commit hooks retain the mutex until their work completes', async ({ authority }) => {
    const order = [];
    const write = authority.write(async tx => { await tx.setMeta('async-hook', 'yes'); order.push('work'); }, {
      async beforeCommit() { await tick(); order.push('before'); },
      async afterCommit() { await tick(); order.push('after'); },
    });
    const read = authority.read(async tx => { order.push('read'); return await tx.getMeta('async-hook'); });
    await write;
    assert.equal(await read, 'yes');
    assert.deepEqual(order, ['work', 'before', 'after', 'read']);
  });

  // The archive (lib/archive/batch.js) halts on any audit sequence gap, so rolled-back writes must not consume sequences.
  contract('rolled-back writes leave committed log sequences contiguous', async ({ authority }) => {
    await authority.write(async tx => { await tx.insertEvent(event(1), 'fp'); await tx.insertAgentMessage(agent(1)); await tx.insertControlledSubstance(controlled(1)); await tx.insertRevision({ revisionId: 'r1', kind: 'change', entry: {} }); });
    await assert.rejects(authority.write(async tx => {
      await tx.insertEvent(event(2), 'fp'); await tx.insertAgentMessage(agent(2, 'agent-1')); await tx.insertControlledSubstance(controlled(2, 'controlled-1')); await tx.insertRevision({ revisionId: 'r2', kind: 'change', entry: {} });
      throw new Error('abort sequence');
    }), /abort sequence/);
    await authority.write(async tx => {
      assert.equal((await tx.insertEvent(event(3), 'fp')).sequence, 2);
      assert.equal(await tx.insertAgentMessage(agent(3, 'agent-1')), 2);
      assert.equal(await tx.insertControlledSubstance(controlled(3, 'controlled-1')), 2);
      assert.equal(await tx.insertRevision({ revisionId: 'r3', kind: 'change', entry: {} }), 2);
    });
  });

  // #178 HA-02 (K2): t.now() is epoch ms on the authority's clock, read once and constant for the whole transaction.
  contract('#178 t.now() is integer epoch ms, constant within one transaction, and the authority names its clock', async ({ authority }) => {
    assert.ok(['database', 'host'].includes(authority.clockSource), 'clockSource is "database" or "host"');
    for (const run of [(work) => authority.read(work), (work) => authority.write(work)]) {
      const before = Date.now();
      const [first, second] = await run(async tx => {
        const a = await tx.now();
        await new Promise(resolve => setTimeout(resolve, 15));
        await tx.getMeta('clinic_id');
        return [a, await tx.now()];
      });
      const after = Date.now();
      assert.ok(Number.isSafeInteger(first), 'an integer');
      if (authority.clockSource === 'database') assert.equal(second, first, 'cached for the transaction');
      assert.ok(first >= before - 60_000 && first <= after + 60_000, 'near the host clock in tests');
    }
  });

  // #261: keyset paging. With afterSeq, rows carry their list position (seq) and only rows after it are returned, so a
  // caller can read every row however small the page, even while it moves rows to another owner in the same transaction.
  contract('durable state lists page by seq after a cursor, in order, within one transaction', async ({ authority }) => {
    await authority.write(async tx => {
      for (const n of [1, 2, 3, 4, 5]) await tx.putState('agent_jobs', { id: `j${n}`, owner: n === 3 ? 'other' : 'open', data: { n }, expiresAt: 9000 });
      const seen = [];
      let cursor = 0;
      for (;;) {
        const page = await tx.listState('agent_jobs', { now: 1000, owner: 'open', limit: 2, afterSeq: cursor });
        if (!page.length) break;
        assert.ok(page.every(row => Number.isSafeInteger(row.seq) && row.seq > cursor), 'each paged row has a seq after the cursor');
        for (const row of page) {
          seen.push(row.id);
          await tx.putState('agent_jobs', { id: row.id, owner: 'moved', data: row.data, expiresAt: row.expiresAt }); // leaves the listed owner
        }
        cursor = page.at(-1).seq;
      }
      assert.deepEqual(seen, ['j1', 'j2', 'j4', 'j5']);
      assert.equal(await tx.countState('agent_jobs', { now: 1000, owner: 'moved' }), 4);
      assert.equal('seq' in (await tx.listState('agent_jobs', { now: 1000 }))[0], false, 'without afterSeq the row shape is unchanged');
    });
  });

  contract('durable state rows expire, list in order by owner, update in place and take once', async ({ authority, make }) => {
    const { STATE_TABLES } = await import('../../lib/storage/authorityPort.js');
    assert.deepEqual([...STATE_TABLES].sort(), [
      'agent_jobs',
      'agent_rerun_receipts',
      'chat_sessions',
      'chat_transcripts',
      'oidc_states',
      'pending_approvals',
      'pending_intakes',
      'proposal_outcomes',
      'staff_sessions',
    ]);
    await authority.write(async tx => {
      for (const table of STATE_TABLES) {
        await tx.putState(table, { id: 'x', owner: null, data: { table }, expiresAt: 2000 });
        assert.deepEqual(await tx.getState(table, 'x', { now: 1000 }), { id: 'x', owner: null, data: { table }, expiresAt: 2000 });
      }
      await tx.putState('chat_sessions', { id: 's1', owner: 'browser', data: { n: 1 }, expiresAt: 2000 });
      await tx.putState('chat_sessions', { id: 's2', owner: 'other', data: { n: 2 }, expiresAt: 500 });
      await tx.putState('chat_sessions', { id: 's3', owner: 'browser', data: { n: 3, nested: { list: [1, 'two'] } }, expiresAt: 3000 });
      assert.equal(await tx.getState('chat_sessions', 's2', { now: 1000 }), null, 'an expired row is not returned');
      assert.equal((await tx.getState('chat_sessions', 's2')).data.n, 2, 'without now, any age is returned');
      assert.deepEqual((await tx.listState('chat_sessions', { now: 1000, owner: 'browser' })).map(row => row.id), ['s1', 's3']);
      assert.equal(await tx.countState('chat_sessions', { now: 1000 }), 3);
      assert.equal(await tx.countState('chat_sessions', { now: 1000, owner: 'browser' }), 2);
      await tx.putState('chat_sessions', { id: 's1', owner: 'browser', data: { n: 9 }, expiresAt: 4000 });
      assert.deepEqual((await tx.listState('chat_sessions', { now: 1000, owner: 'browser' })).map(row => [row.id, row.data.n]), [['s1', 9], ['s3', 3]], 'an upsert keeps its place');
      assert.equal(await tx.updateState('chat_sessions', 's3', { n: 4 }), true);
      assert.equal(await tx.updateState('chat_sessions', 'absent', { n: 4 }), false, 'update never creates a row');
      assert.equal(await tx.getState('chat_sessions', 'absent'), null);
      assert.equal(await tx.takeState('chat_sessions', 's3', { now: 1000, owner: 'other' }), null, 'another owner cannot take it');
      assert.equal(await tx.takeState('chat_sessions', 's2', { now: 1000 }), null, 'an expired row cannot be taken');
      assert.deepEqual(await tx.takeState('chat_sessions', 's3', { now: 1000, owner: 'browser' }), { id: 's3', owner: 'browser', data: { n: 4 }, expiresAt: 3000 });
      assert.equal(await tx.takeState('chat_sessions', 's3', { now: 1000 }), null, 'a take is single use');
      await tx.deleteState('chat_sessions', 's1');
      assert.equal(await tx.getState('chat_sessions', 's1'), null);
    });
    await assert.rejects(authority.read(async tx => await tx.getState('records', 'x')), /state table/);
    await assert.rejects(authority.write(async tx => await tx.putState('audit_events', { id: 'x', data: {}, expiresAt: 1 })), /state table/);
    await authority.close();
    const reopened = make();
    try { assert.equal((await reopened.read(async tx => await tx.getState('staff_sessions', 'x'))).data.table, 'staff_sessions', 'rows survive a reopen'); }
    finally { await reopened.close(); }
  });

  // A second authority stands in for another process on the same data. The calls are sequential because a
  // node:sqlite connection waits for the file lock synchronously; the write lock itself is what makes a take single use.
  // #185 HA-09 (K3): a deferred agent job is ordinary durable-state data; it waits, resumes and survives a reopen.
  contract('agent jobs hold a deferred state through claim, transition and reopen', async ({ authority, make }) => {
    const { createDurableState } = await import('../../lib/durableState.js');
    const { claimJob, deferredPatch } = await import('../../lib/agents/jobs.js');
    const state = createDurableState({ authority });
    const at = await state.clock();
    await state.put('agent_jobs', { id: 'j1', owner: 'open', ttlMs: 60_000, data: { agentId: 'visit-summary', visitId: 'v1', status: 'deferred', attempts: 0, queuedAt: at, nextAt: at, deferredAt: at } });
    assert.equal(await state.claim('agent_jobs', 'open', (job, now) => claimJob(job, now, 1000, { available: false })), null, 'no provider: not claimed');
    const claimed = await state.claim('agent_jobs', 'open', (job, now) => claimJob(job, now, 1000, { available: true }));
    assert.deepEqual([claimed.data.status, claimed.data.attempts], ['running', 1]);
    assert.equal(await state.transition('agent_jobs', 'j1', (job, now) => ({ data: { ...job, claim: null, leaseUntil: null, ...deferredPatch(job, now, { digest: 'd' }) }, owner: 'open' })), true);
    await authority.close();
    const reopened = make();
    try {
      const row = await createDurableState({ authority: reopened }).get('agent_jobs', 'j1');
      assert.deepEqual([row.owner, row.data.status, row.data.attempts, row.data.deferredAt, row.data.sourceDigest], ['open', 'deferred', 0, at, 'd']);
    } finally { await reopened.close(); }
  });

  contract('a state take is single use across two authorities on the same data', async ({ authority, make }) => {
    await authority.write(async tx => { await tx.putState('pending_intakes', { id: 'p1', owner: 's', data: { plan: 1 }, expiresAt: Date.now() + 60000 }); });
    const other = make();
    try {
      const takes = [];
      for (const each of [other, authority, other]) takes.push(await each.write(async tx => await tx.takeState('pending_intakes', 'p1', { now: Date.now(), owner: 's' })));
      assert.deepEqual(takes.map(Boolean), [true, false, false]);
    } finally { await other.close(); }
  });

  contract('rate windows count atomically, reset after the window and are shared', async ({ authority, make }) => {
    await authority.write(async tx => {
      assert.deepEqual(await tx.hitRateWindow({ key: 'chat:actor:a', windowMs: 100, now: 1000 }), { count: 1, resetAt: 1100 });
      assert.deepEqual(await tx.hitRateWindow({ key: 'chat:actor:a', windowMs: 100, now: 1099 }), { count: 2, resetAt: 1100 });
      assert.deepEqual(await tx.hitRateWindow({ key: 'chat:actor:b', windowMs: 100, now: 1099 }), { count: 1, resetAt: 1199 });
      assert.deepEqual(await tx.hitRateWindow({ key: 'chat:actor:a', windowMs: 100, now: 1100 }), { count: 1, resetAt: 1200 }, 'a new window starts');
    });
    const other = make();
    try {
      const hits = [];
      for (let n = 0; n < 6; n++) hits.push(await (n % 2 ? other : authority).write(async tx => await tx.hitRateWindow({ key: 'shared', windowMs: 60000, now: 5000 })));
      assert.deepEqual(hits.map(hit => hit.count), [1, 2, 3, 4, 5, 6]);
    } finally { await other.close(); }
  });

  contract('the sweep removes expired rows except pending approvals, which expire through the gate', async ({ authority }) => {
    await authority.write(async tx => {
      for (const table of ['oidc_states', 'staff_sessions', 'chat_sessions', 'pending_intakes', 'proposal_outcomes']) {
        await tx.putState(table, { id: 'old', data: {}, expiresAt: 100 });
        await tx.putState(table, { id: 'live', data: {}, expiresAt: 5000 });
      }
      await tx.putState('pending_approvals', { id: 'a1', owner: 's', data: { n: 1 }, expiresAt: 100 });
      await tx.putState('pending_approvals', { id: 'a2', owner: 's', data: { n: 2 }, expiresAt: 200 });
      await tx.putState('pending_approvals', { id: 'a3', owner: 's', data: { n: 3 }, expiresAt: 5000 });
      await tx.hitRateWindow({ key: 'old', windowMs: 100, now: 0 });
      await tx.hitRateWindow({ key: 'live', windowMs: 10000, now: 0 });
      assert.equal(await tx.sweepState({ now: 1000 }), 6);
      assert.equal(await tx.sweepState({ now: 1000 }), 0);
      for (const table of ['oidc_states', 'staff_sessions', 'chat_sessions', 'pending_intakes', 'proposal_outcomes']) {
        assert.equal(await tx.getState(table, 'old'), null);
        assert.notEqual(await tx.getState(table, 'live'), null);
      }
      assert.equal(await tx.countState('pending_approvals'), 3, 'the sweep leaves pending approvals for the gate');
      assert.deepEqual((await tx.hitRateWindow({ key: 'live', windowMs: 10000, now: 1000 })).count, 2, 'a live window is kept');
      assert.deepEqual((await tx.takeExpiredState('pending_approvals', { now: 1000, limit: 1 })).map(row => row.id), ['a1']);
      assert.deepEqual((await tx.takeExpiredState('pending_approvals', { now: 1000 })).map(row => [row.id, row.data.n]), [['a2', 2]]);
      assert.deepEqual(await tx.takeExpiredState('pending_approvals', { now: 1000 }), []);
      assert.equal(await tx.countState('pending_approvals'), 1);
    });
  });

  contract('beforeCommit rolls back, afterCommit leaves durable data, and hooks run after awaited work', async ({ authority, make }) => {
    const order = [];
    await assert.rejects(authority.write(async tx => { await tick(); await tx.setMeta('hook', 'before'); order.push('work'); }, { beforeCommit() { order.push('before'); throw new Error('crash before'); }, afterCommit() { order.push('after'); } }), /crash before/);
    assert.deepEqual(order, ['work', 'before']);
    assert.equal(await authority.read(async tx => await tx.getMeta('hook')), null);
    await assert.rejects(authority.write(async tx => { await tick(); await tx.setMeta('hook', 'after'); }, { afterCommit() { throw new Error('crash after'); } }), /crash after/);
    await authority.close();
    const reopened = make();
    try { assert.equal(await reopened.read(async tx => await tx.getMeta('hook')), 'after'); } finally { await reopened.close(); }
  });

  // #140 DB-07: snapshot bodies are exact bytes; listing is metadata only, ordered by id; quarantined rows stay listed as such.
  contract('snapshots store exact bodies, list metadata in id order, quarantine and delete', async ({ authority, make }) => {
    await authority.write(async tx => {
      await tx.insertSnapshot(snapshotRow('b'));
      await tx.insertSnapshot({ ...snapshotRow('a', '2026-12-23T12:00:00.000Z', 'shutdown'), clinicId: null });
    });
    await assert.rejects(authority.write(async tx => { await tx.insertSnapshot(snapshotRow('a')); }), 'snapshot ids are unique');
    await authority.close();
    const reopened = make();
    try {
      await reopened.read(async tx => {
        const listed = await tx.listSnapshots();
        assert.deepEqual(listed.map(s => s.id), ['a', 'b']);
        assert.deepEqual(listed[0], { id: 'a', createdAt: '2026-12-23T12:00:00.000Z', trigger: 'shutdown', patients: 1, visits: 2, clinicId: null, sha256: 'a'.repeat(64), quarantined: false });
        assert.equal('body' in listed[1], false, 'listing never carries bodies');
        const got = await tx.getSnapshot('b');
        assert.ok(Buffer.isBuffer(got.body));
        assert.deepEqual([...got.body], [0x1f, 0x8b, 0, 255, 1]);
        assert.equal(got.clinicId, 'north');
        assert.equal(await tx.getSnapshot('absent'), null);
      });
      await reopened.write(async tx => { await tx.quarantineSnapshot('b'); await tx.deleteSnapshot('a'); });
      await reopened.read(async tx => {
        assert.deepEqual((await tx.listSnapshots()).map(s => [s.id, s.quarantined]), [['b', true]]);
      });
    } finally { await reopened.close(); }
  });

  contract('archive checkpoints keep state and the pending body per scope and clinic', async ({ authority }) => {
    await authority.write(async tx => {
      assert.equal(await tx.getArchiveCheckpoint('audit', 'north'), null);
      await tx.putArchivePendingBody({ scope: 'audit', clinicId: 'north', body: Buffer.from('exact bytes'), sha256: 'f'.repeat(64), updatedAt: stamp });
      await tx.putArchiveCheckpoint({ scope: 'audit', clinicId: 'north', state: { lastSequence: 4, classes: { clinical: { nextBatchIndex: 1 } } }, updatedAt: stamp });
      await tx.putArchiveCheckpoint({ scope: 'retained/agent-messages', clinicId: 'north', state: { lastSequence: 1 }, updatedAt: stamp });
    });
    await authority.read(async tx => {
      const audit = await tx.getArchiveCheckpoint('audit', 'north');
      assert.deepEqual(audit.state, { lastSequence: 4, classes: { clinical: { nextBatchIndex: 1 } } });
      assert.equal(audit.pendingBody.toString(), 'exact bytes');
      assert.equal(audit.pendingSha256, 'f'.repeat(64));
      assert.deepEqual((await tx.getArchiveCheckpoint('retained/agent-messages', 'north')).state, { lastSequence: 1 });
      assert.equal((await tx.getArchiveCheckpoint('retained/agent-messages', 'north')).pendingBody, null);
      assert.equal(await tx.getArchiveCheckpoint('audit', 'south'), null, 'checkpoints are per clinic');
    });
    await authority.write(async tx => { await tx.putArchivePendingBody({ scope: 'audit', clinicId: 'north', body: null, sha256: null, updatedAt: stamp }); });
    await authority.read(async tx => {
      const audit = await tx.getArchiveCheckpoint('audit', 'north');
      assert.equal(audit.pendingBody, null);
      assert.equal(audit.state.lastSequence, 4, 'clearing the body keeps the state');
    });
  });

  contract('the alerts outbox appends in order and tracks delivery state', async ({ authority }) => {
    const seqs = await authority.write(async tx => [await tx.insertAlert(alertRow()), await tx.insertAlert({ ...alertRow('archive_source_gap'), severity: 'critical', delivery: 'none' })]);
    assert.deepEqual(seqs, [1, 2]);
    await authority.write(async tx => { await tx.updateAlertDelivery(1, { delivery: 'failed', attempts: 10, lastAttemptAt: stamp }); });
    await authority.read(async tx => {
      const all = await tx.listAlerts();
      assert.deepEqual(all.map(a => [a.seq, a.alert, a.delivery, a.attempts]), [[1, 'archive_backlog', 'failed', 10], [2, 'archive_source_gap', 'none', 0]]);
      assert.deepEqual(all[0].details, { pendingEvents: 3 });
      assert.equal(all[0].lastAttemptAt, stamp);
      assert.deepEqual((await tx.listAlerts({ delivery: 'none' })).map(a => a.seq), [2]);
      assert.equal((await tx.listAlerts({ limit: 1 })).length, 1);
    });
  });

  // #140 AC6: an exclusive named lock (SQLite fenced lease; PostgreSQL advisory lock on a dedicated session).
  contract('acquireLock is exclusive until release and validates its arguments', async ({ authority, make }) => {
    const first = await authority.acquireLock('archive.north.audit', { ttlMs: 5000 });
    assert.ok(first, 'the first caller gets the lock');
    assert.equal(first.lost, false);
    assert.equal(await authority.acquireLock('archive.north.audit', { ttlMs: 5000 }), null, 'same authority: held');
    const other = make();
    try {
      assert.equal(await other.acquireLock('archive.north.audit', { ttlMs: 5000 }), null, 'another authority (process): held');
      const unrelated = await other.acquireLock('archive.north.retained.agent-messages');
      assert.ok(unrelated, 'locks are per name');
      await unrelated.release();
      await first.release();
      await first.release(); // idempotent
      const second = await other.acquireLock('archive.north.audit', { ttlMs: 5000 });
      assert.ok(second, 'release lets another caller acquire');
      if (first.fence !== undefined && second.fence !== undefined) assert.ok(second.fence > first.fence, 'fences only increase');
      await second.release();
    } finally { await other.close(); }
    for (const bad of ['', '../x', 'has space', 'x'.repeat(129), 7]) await assert.rejects(authority.acquireLock(bad), /lock name/i);
    for (const ttlMs of [0, 999, 3600001, 1.5, 'x']) await assert.rejects(authority.acquireLock('ok', { ttlMs }), /ttlMs/);
  });

}
