#!/usr/bin/env node
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateGates, renderGateReport } from '../lib/rx/catalogGates.js';

export async function catalogGatesCli(args = process.argv.slice(2), { output = process.env.GITHUB_OUTPUT } = {}) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--diff', '--min-drugs', '--max-removal-percent'].includes(args[i]) || args[i + 1] === undefined) throw Error('Expected --diff path [--min-drugs N] [--max-removal-percent N]');
    options[args[i]] = args[i + 1];
  }
  if (!options['--diff']) throw Error('--diff is required');
  const diff = JSON.parse(await readFile(options['--diff'], 'utf8'));
  const result = evaluateGates(diff, {
    ...(options['--min-drugs'] !== undefined ? { minDrugs: Number(options['--min-drugs']) } : {}),
    ...(options['--max-removal-percent'] !== undefined ? { maxRemovalPercent: Number(options['--max-removal-percent']) } : {}),
  });
  diff.gates = result.gates;
  await writeFile(options['--diff'], JSON.stringify(diff, null, 2) + '\n');
  if (output) await appendFile(output, `pass=${result.pass}\n`);
  // A tripped gate is a successful evaluation: publish the PR for review.
  return renderGateReport(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  catalogGatesCli().then((report) => console.log(report)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
