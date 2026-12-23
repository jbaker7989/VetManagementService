/** GitHub client injected by actions/github-script; tests never write to GitHub. */
export async function reportAuditFailure({ github, owner, repo, summary, runUrl }) {
  const title = 'Dependency audit: new high or critical advisory';
  const issues = await github.paginate(github.rest.issues.listForRepo, { owner, repo, state: 'all', per_page: 100 });
  const existing = issues.find((issue) => !issue.pull_request && issue.title === title);
  const body = `${summary}\n\nAudit run: ${runUrl}\n`;
  if (existing) await github.rest.issues.update({ owner, repo, issue_number: existing.number, title, body, state: 'open' });
  else await github.rest.issues.create({ owner, repo, title, body });
}
