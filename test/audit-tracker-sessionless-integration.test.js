import test from "node:test";
import assert from "node:assert/strict";
import { createAudit } from "../lib/audit.js";
import { auditTrackerFamilies, renderExposition } from "../lib/metrics.js";
import { args, firstCaller, runDiagnosticPhase, secondCaller, sessionId } from "./helpers/sessionlessTracker.js";

test("#300 integration AC1/AC2/AC3: public diagnostics feed the JSON line sink and metrics renderer", () => {
  const lines = [];
  const audit = createAudit({ now: () => 2000, sink: (entry) => lines.push(JSON.stringify(entry)) });
  const alerts = () => lines.map((line) => JSON.parse(line)).filter(({ level }) => level === "alert");
  runDiagnosticPhase(audit, "split");
  assert.equal(lines.filter((line) => line.includes('"tool_call"')).length, 21);
  assert.deepEqual(alerts(), []);

  runDiagnosticPhase(audit, "heavy");
  assert.deepEqual(alerts().map(({ event, source, actor, sessionId: session }) => [event, source, actor.id, session]),
    [["bulk_reads", firstCaller.source, firstCaller.actor.id, undefined]]);
  assert.ok(lines.every((line) => !line.includes(args.name)));
  assert.ok(lines.every((line) => !line.includes("display name")));
  const metrics = renderExposition(auditTrackerFamilies(audit.trackerStats()));
  assert.match(metrics, /^vet_audit_tracker_keys 3$/m);
  for (const secret of [firstCaller.actor.id, secondCaller.actor.id, sessionId]) assert.ok(!metrics.includes(secret));
});
