import assert from "node:assert/strict";
import test from "node:test";
import { claimJob } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createDurableState } from "../lib/durableState.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { ADAPTERS, DESK, twoProcesses } from "./helpers/durableAdapters.js";
import { clinicOver, processOver } from "./helpers/ma15.js";
import { clampStatePages } from "./helpers/statePageClamp.js";
import { CAP, readBacklog, seedBacklog } from "./helpers/claimBacklog.js";

function pauseAtPage(authority, lastId, cap) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const pages = [];
  // Observe the real adapter result. Only the small boundary mutation control lowers its cap.
  const write = authority.write.bind(authority);
  authority.write = (work, hooks) => write((tx) => work(new Proxy(tx, {
    get(target, key) {
      if (key !== "listState") return target[key];
      return async (table, options) => {
        const page = await target.listState(table, cap ? { ...options, limit: Math.min(cap, options.limit ?? CAP) } : options);
        if (table === JOBS_TABLE) {
          const last = page.at(-1);
          pages.push({ ...options, count: page.length, last: last?.seq });
          if (last?.id === lastId) {
            entered.resolve();
            await release.promise;
          }
        }
        return page;
      };
    },
  })), hooks);
  return { entered: entered.promise, release: release.resolve, pages, restore: () => { authority.write = write; } };
}

async function raceAtPage(pause, first, startSecond) {
  const started = Promise.withResolvers();
  let second;
  try {
    assert.equal(await Promise.race([pause.entered.then(() => "page"), first.then(() => "finished")]), "page");
    second = startSecond(started.resolve);
    await Promise.race([started.promise, second.then(() => assert.fail("the competing writer finished before entering"))]);
  } finally {
    pause.release();
    await Promise.allSettled([first, second]);
    pause.restore();
  }
  return Promise.all([first, second]);
}

for (const [adapter, factory, skip] of ADAPTERS) {
  for (const initial of ["queued", "expired running"]) {
    test(`#340 integration ${adapter} AC1/AC3/AC5: two workers race for a later ${initial} job`, { skip, timeout: 45_000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const backlog = await seedBacklog(f.first.authority);
      await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
      const id = await f.second.authority.write(async (tx) => {
        const prefix = await tx.listState(JOBS_TABLE, { owner: "open", afterSeq: 0 });
        assert.equal(prefix.length, CAP, "the real adapter caps its default page at 10,000");
        assert.equal(prefix.at(-1).id, backlog.at(-1).id);
        const [job] = await tx.listState(JOBS_TABLE, { owner: "open", afterSeq: prefix.at(-1).seq });
        assert.equal(job.data.visitId, f.visitId);
        if (initial === "expired running") {
          await tx.updateState(JOBS_TABLE, job.id, {
            ...job.data, status: "running", attempts: 1, claim: "lost-worker",
            leaseUntil: (await tx.now()) - 1,
          });
        }
        return job.id;
      });

      const pause = pauseAtPage(f.first.authority, backlog.at(-1).id);
      const winner = f.a.jobs.runOnce();
      const results = await raceAtPage(pause, winner, (started) => processOver(f.second, {
        runModel: f.runModel,
        wrapState: (state) => ({ ...state, claim: (...args) => { started(); return state.claim(...args); } }),
      }).jobs.runOnce());
      const saved = await f.second.authority.read((tx) => tx.getState(JOBS_TABLE, id));
      assert.deepEqual(results, [true, false], `exactly one worker claims the later ${initial} job (actual status: ${saved.data.status})`);
      assert.deepEqual(f.calls, ["visit-summary"]);
      assert.deepEqual(pause.pages.map(({ count }) => count), [...Array(10).fill(1000), 1]);
      assert.ok(pause.pages.every(({ now, owner, limit }) => now === pause.pages[0].now && owner === "open" && limit === 1000));
      assert.deepEqual(pause.pages.map(({ afterSeq }) => afterSeq), [0, ...pause.pages.slice(0, -1).map(({ last }) => last)]);

      const drafts = await f.drafts(processOver(f.second).gate);
      const attempts = (await f.second.listAuditEvents({ action: "agent.job" }))
        .map(({ outcome, metadata }) => [metadata.attempt, outcome, metadata.reason ?? null]);
      const expected = initial === "queued" ? [[1, "success", null]] : [[1, "failure", "lease_expired"], [2, "success", null]];
      assert.deepEqual(attempts, expected);
      assert.deepEqual(drafts.map(({ id: proposalId }) => proposalId), [saved.data.proposalId]);
      assert.equal((await f.second.listAuditEvents({ action: WORKFLOW_ACTIONS.proposal })).length, 1);
      assert.deepEqual([saved.owner, saved.data.status, saved.data.attempts, saved.data.claim], [f.visitId, "drafted", expected.length, null]);
      assert.deepEqual(await readBacklog(f.second.authority), backlog);
      t.diagnostic(`First worker won ${id}; page sizes ${pause.pages.map(({ count }) => count)}; status drafted, proposals 1, attempts ${JSON.stringify(attempts)}, unchanged backlog ${backlog.length}`);
      await f.a.gate.cancelAll();
    });
  }

  test(`#340 integration ${adapter} AC3/AC5: an owner change waits behind the scan at a page boundary`, { skip, timeout: 15_000 }, async (t) => {
    const { first, second } = await twoProcesses(t, factory);
    const a = createDurableState({ authority: first.authority });
    const b = createDurableState({ authority: second.authority });
    await first.authority.write(async (tx) => {
      const at = await tx.now();
      const add = (id, owner, status) => tx.putState(JOBS_TABLE, {
        id, owner, expiresAt: at + 60_000, data: { status, queuedAt: at, nextAt: at, attempts: 0 },
      });
      await add("boundary-held", "open", "held");
      await add("older-due", "other-owner", "queued");
      await add("later-due", "open", "queued");
    });
    const decide = (job, at) => claimJob(job, at, 60_000);
    const pause = pauseAtPage(first.authority, "boundary-held", 1);
    const [picked, moved] = await raceAtPage(pause, a.claim(JOBS_TABLE, "open", decide), (started) => {
      const change = b.transition(JOBS_TABLE, "older-due", (job) => ({ data: job, owner: "open" }));
      started();
      return change;
    });
    assert.equal(picked?.id, "later-due", "the scan cannot see another writer's owner change mid-transaction");
    assert.equal(moved, true);
    clampStatePages(second.authority, 1, { methods: ["write"] });
    assert.equal((await b.claim(JOBS_TABLE, "open", decide))?.id, "older-due", "the next invocation finds the newly open older row");
    assert.equal(await b.claim(JOBS_TABLE, "open", decide), null);
  });
}
