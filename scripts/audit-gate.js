#!/usr/bin/env node
import { readFile, appendFile } from 'node:fs/promises';
import { runAudit } from '../lib/auditGate.js';

let result;
try {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--allowlist')) throw new Error();
  const allowlist = JSON.parse(await readFile(args[1] ?? new URL('../security/audit-allowlist.json', import.meta.url), 'utf8'));
  result = await runAudit({ allowlist });
} catch {
  result = { ok: false, summary: '# Dependency audit\n\nFAIL: allowlist unreadable or invalid arguments; audit failed closed.\n' };
}
console.log(result.summary);
if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, result.summary);
  } catch {
    console.error('Cannot write dependency audit step summary.');
    result.ok = false;
  }
}
process.exitCode = result.ok ? 0 : 1;
