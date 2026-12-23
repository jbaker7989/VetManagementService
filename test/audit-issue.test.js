import test from 'node:test';
import assert from 'node:assert/strict';
import { reportAuditFailure } from '../scripts/report-audit-failure.js';

test('70 integration: weekly reporter creates once then updates the exact matching issue, even closed', async () => {
  const issues = [{ number: 1, title: 'Dependency audit: new high or critical advisory extra' }];
  const writes = [];
  const github = { paginate: async (method, args) => { assert.equal(args.state, 'all'); return issues; }, rest: { issues: { listForRepo() {}, create: async (args) => { writes.push(['create', args]); issues.push({ number: 2, title: args.title, state: 'closed' }); }, update: async (args) => writes.push(['update', args]) } } };
  for (let i = 0; i < 2; i++) await reportAuditFailure({ github, owner: 'o', repo: 'r', summary: 'Audit failed: GHSA-aaaa-bbbb-cccc', runUrl: 'https://github.com/o/r/actions/runs/1' });
  assert.deepEqual(writes.map(([kind]) => kind), ['create', 'update']);
  assert.equal(writes[1][1].issue_number, 2);
  assert.match(writes[1][1].body, /Audit failed: GHSA/);
  assert.equal(writes[1][1].state, 'open');
});
