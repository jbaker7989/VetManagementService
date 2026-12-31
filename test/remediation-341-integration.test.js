import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { clinicOver, processOver } from "./helpers/ma15.js";
import { APPROVALS, assertPublished, barrier, blockedAt, expireClaim, publication } from "./helpers/remediation341.js";

const ABANDONED = [1, "failure", "lease_expired"];
const SUCCESS = [2, "success", null];
const boundaries = ["insert", "cancellation", "proposal event", "proposal marker", "success audit", "job update"];

for (const [name, factory, skip] of ADAPTERS) {
  for (const boundary of boundaries) {
    test(`integration (${name}, AC1–AC3, AC5, AC7): takeover before ${boundary}`, { skip, timeout: 20000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const pause = barrier();
      let afterSuccessAudit = false;
      let refusal;
      async function atBoundary(point, work) {
        if (point !== boundary) return work();
        await pause.pause();
        try { return await work(); }
        catch (error) { refusal = error.code; throw error; }
      }
      const A = processOver(f.first, {
        runModel: f.runModel,
        wrapGateState: (state) => ({ ...state,
          addCapped(table, row, options) {
            const insert = () => state.addCapped(table, row, options);
            return table === APPROVALS ? atBoundary("insert", insert) : insert();
          },
          update(table, id, data, options) {
            const update = () => state.update(table, id, data, options);
            return table === APPROVALS ? atBoundary("proposal marker", update) : update();
          },
        }),
        wrapWorkflow: (workflow) => ({ ...workflow,
          proposal: (input) => atBoundary("proposal event", () => workflow.proposal(input)),
        }),
        wrapStore: (store) => ({ ...store,
          async appendAuditEvent(input, options) {
            const success = input.action === "agent.job" && input.outcome === "success";
            const append = () => store.appendAuditEvent(input, options);
            const event = await (success ? atBoundary("success audit", append) : append());
            if (success) afterSuccessAudit = true;
            return event;
          },
        }),
        wrapState: (state) => ({ ...state,
          transition(table, id, change) {
            const update = () => state.transition(table, id, change);
            return afterSuccessAudit && table === JOBS_TABLE ? atBoundary("job update", update) : update();
          },
        }),
      });
      if (boundary === "cancellation") {
        const cancel = A.gate.cancelSession;
        A.gate.cancelSession = (...args) => atBoundary("cancellation", () => cancel(...args));
      }
      const B = processOver(f.second, { runModel: f.runModel });
      await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
      const { id } = await f.row("visit-summary");
      const running = A.jobs.runOnce();
      running.catch(() => {});
      try {
        await blockedAt(pause, running);
        const before = await publication(f.second, B.state, id);
        const aRun = before.job.runId;
        assert.ok(aRun, "the first worker passed the pre-write claim check");
        assert.equal(await B.jobs.runOnce(), false, "a live lease cannot be taken over");
        await expireClaim(B.state, id);
        assert.equal(await B.jobs.runOnce(), true);
        const won = await publication(f.second, B.state, id);
        pause.release();
        assert.equal(await running, true);
        const after = await publication(f.second, B.state, id);
        const adopted = !["insert", "cancellation"].includes(boundary);
        t.diagnostic(`A parked at ${boundary}; B completed ${won.job.proposalId} / ${won.job.runId}; A resumed with durable draft IDs: ${after.rows.map((row) => row.id).join(", ")}`);
        assert.equal(after.rows.length, 1, "A must not publish a second draft after B finishes");
        assert.deepEqual(after, won, "A may not mutate the winner's row, audit, or job link");
        assert.equal(refusal, "LEASE_FENCED", "the stale writer was refused before replaying the write");
        assert.equal(A.workflow.isActiveRun(aRun), false, "A has released its local run");
        assert.equal(after.job.runId === aRun, adopted, "a committed draft is adopted by its original run");
        const expectedAttempts = boundary === "job update" ? [[1, "success", null]] : [ABANDONED, SUCCESS];
        const draftId = assertPublished(after, { jobId: id, runId: adopted ? aRun : won.job.runId, attempts: expectedAttempts });
        assert.equal(A.gate.isLocal(draftId), false, "A has no runtime approval after it loses publication");
        assert.deepEqual(f.calls, Array(adopted ? 1 : 2).fill("visit-summary"));
        assert.equal(await B.jobs.runOnce(), false);
      } finally {
        pause.release();
        await running.catch(() => {});
        await A.gate.releaseLocal();
        await B.gate.releaseLocal();
      }
    });
  }

  test(`integration (${name}, AC1, AC2, AC5): a competing writer waits and adopts a committed insert`, { skip, timeout: 20000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const writer = barrier();
    const event = barrier();
    const begun = Promise.withResolvers();
    let waiting = false;
    let expiryUpdated = false;
    const A = processOver(f.first, { runModel: f.runModel,
      wrapGateState: (state) => ({ ...state, addCapped: (table, row, options) => state.addCapped(table, row, {
        ...options, async guard(tx) {
          await options.guard?.(tx);
          await writer.pause();
        },
      }) }),
      wrapWorkflow: (workflow) => ({ ...workflow,
        async proposal(input) { await event.pause(); return workflow.proposal(input); },
      }),
    });
    const B = processOver(f.second, { runModel: f.runModel });
    const authority = f.second.authority;
    const write = authority.write.bind(authority);
    authority.write = (work, hooks) => {
      if (waiting) begun.resolve();
      return write(work, hooks);
    };
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    const { id } = await f.row("visit-summary");
    const running = A.jobs.runOnce();
    running.catch(() => {});
    let expire;
    try {
      await blockedAt(writer, running);
      if (name === "SQLite") {
        const contender = new DatabaseSync(f.fixture.authority.file);
        try {
          contender.exec("PRAGMA busy_timeout = 0");
          assert.throws(() => contender.exec("BEGIN IMMEDIATE"), { errcode: 5 });
        } finally { contender.close(); }
      }
      waiting = true;
      expire = expireClaim(B.state, id).then(() => { expiryUpdated = true; });
      expire.catch(() => {});
      await begun.promise;
      assert.equal(expiryUpdated, false, "expiry write cannot pass the held publication writer");
      writer.release();
      await blockedAt(event, running);
      await expire;
      await B.jobs.runOnce();
      const won = await publication(f.second, B.state, id);
      event.release();
      await running;
      assert.deepEqual(await publication(f.second, B.state, id), won);
      assertPublished(won, { jobId: id, runId: won.job.runId, attempts: [ABANDONED, SUCCESS] });
      assert.deepEqual(f.calls, ["visit-summary"]);
      t.diagnostic(`takeover waited behind insert then adopted ${won.job.proposalId} / ${won.job.runId}`);
    } finally {
      authority.write = write;
      writer.release();
      event.release();
      await expire?.catch(() => {});
      await running.catch(() => {});
      await A.gate.releaseLocal();
      await B.gate.releaseLocal();
    }
  });
}

const [pgName, pgFactory, pgSkip] = ADAPTERS[1];
test(`integration (${pgName}, AC1, AC2, AC5): a real 40001 retries the publication writer exactly once`, { skip: pgSkip, timeout: 20000 }, async (t) => {
  const f = await clinicOver(t, pgFactory, { enable: ["visit-summary"] });
  // The sequence is deliberately outside transactional rollback, so only the first insert triggers 40001.
  const { owner, schema } = f.fixture;
  await owner.query(`
    CREATE SEQUENCE publication_fault;
    CREATE FUNCTION retry_first_draft() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      IF nextval('${schema}.publication_fault') = 1 THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'synthetic serialization retry';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER retry_first_draft BEFORE INSERT ON pending_approvals FOR EACH ROW EXECUTE FUNCTION retry_first_draft();
  `);
  let checks = 0;
  const A = processOver(f.first, { runModel: f.runModel, wrapGateState: (state) => ({ ...state,
    addCapped: (table, row, options) => state.addCapped(table, row, {
      ...options, async guard(tx) {
        if (options.guard) { checks++; await options.guard(tx); }
      },
    }),
  }) });
  try {
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    const { id } = await f.row("visit-summary");
    assert.equal(await A.jobs.runOnce(), true);
    const B = processOver(f.second, { runModel: f.runModel });
    const won = await publication(f.second, B.state, id);
    assert.equal(f.first.authority.metrics().retries.serialization, 1);
    assert.equal(checks, 2, "both transaction callbacks check the current claim");
    const draftId = assertPublished(won, { jobId: id, runId: won.job.runId, attempts: [[1, "success", null]] });
    assert.equal(A.gate.isLocal(draftId), true);
    assert.equal(await A.gate.releaseLocal(), 1, "one confirmed local action");
    assert.deepEqual(f.calls, ["visit-summary"]);
    t.diagnostic(`40001 replay checked claim ${checks} times and published ${draftId}`);
  } finally {
    await A.gate.releaseLocal();
  }
});
