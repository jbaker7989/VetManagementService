import childProcess from 'node:child_process';
import { on } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

export async function releaseSpareWarmup(spare, { signal = AbortSignal.timeout(20000) } = {}) {
  const messages = on(spare, 'message', { signal, close: ['exit'] });
  try {
    spare.send({ evalWarmupRelease: 1 });
    for await (const [message] of messages) {
      if (message?.ready === 1) return;
    }
  } catch (cause) {
    const reason = cause.name === 'AbortError' ? 'the IPC wait reached its deadline' : 'IPC failed';
    throw new Error(`Spare worker ${spare.pid} did not report ready: ${reason}`, { cause });
  } finally {
    await messages.return();
  }
  throw new Error(`Spare worker ${spare.pid} exited before reporting ready`);
}

// The first case worker and its spare pause here before Node evaluates either worker module graph.
if (process.send && process.env.VET_329_WARMUP_GATE) {
  const messages = on(process, 'message', { signal: AbortSignal.timeout(30000), close: ['disconnect'] });
  process.send({ evalWarmupGated: 1 }, () => {});
  for await (const [message] of messages) {
    if (message?.evalWarmupRelease === 1 && process.env.VET_329_WARMUP_GATE === 'release') break;
  }
} else if (!process.send && process.env.VET_329_CPUS) {
  const cpus = Number(process.env.VET_329_CPUS);
  os.availableParallelism = () => cpus;
  process.stderr.write(`eval-worker-host-cpus ${os.availableParallelism()}\n`);

  let completedCases = 0;
  let dispatchedCases = 0;
  const startingWorkers = [];
  let controlledSpare;
  const fork = childProcess.fork;
  childProcess.fork = (script, args, options) => {
    // The background bundle builder forks too, but only case workers have a case data directory.
    if (!options?.env?.VET_DATA_DIR) return fork(script, args, options);
    const forkedAfter = completedCases;
    const hold = process.env.VET_329_CONTROL_WARMUP === '1' && dispatchedCases === 0;
    const child = fork(script, args, hold ? { ...options, env: { ...options.env, VET_329_WARMUP_GATE: 'release' } } : options);
    process.stderr.write(`eval-worker-artifacts ${JSON.stringify([options.env.VET_DATA_DIR, options.env.NODE_COMPILE_CACHE])}\n`);
    if (hold) startingWorkers.push(child);
    const send = child.send;
    child.send = function (message, ...rest) {
      if (!message?.golden) return send.call(this, message, ...rest);
      const caseIndex = ++dispatchedCases;
      process.stderr.write(`eval-worker-forked-after ${forkedAfter}\n`);
      child.once('exit', () => { completedCases++; });
      if (this === controlledSpare) process.stderr.write(`eval-worker-controlled-spare-used-for ${caseIndex}\n`);
      if (caseIndex === 1 && startingWorkers.length) {
        // The bundle can change the physical fork order. Identify the spare by case assignment.
        controlledSpare = startingWorkers.find(worker => worker !== this);
        // Hold dispatch until real IPC readiness so scheduling speed cannot decide whether the spare
        // finishes startup before case two needs it.
        Promise.all(startingWorkers.map(worker => releaseSpareWarmup(worker))).then(() => {
          if (controlledSpare) process.stderr.write('eval-worker-spare-ready-before-first-dispatch\n');
          send.call(this, message, ...rest);
        }).catch(error => {
          // The replay runner includes the CLI stdout tail on failure. Use the CLI's normal abort cleanup.
          process.stdout.write(`${error.message}\n`, () => process.emit('SIGTERM'));
        });
        return true;
      }
      return send.call(this, message, ...rest);
    };
    return child;
  };
  syncBuiltinESMExports();
}
