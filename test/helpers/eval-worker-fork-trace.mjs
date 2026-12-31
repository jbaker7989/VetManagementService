import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export async function releaseSpareWarmup(spare) {
  spare.send({ evalWarmupRelease: 1 });
}

// Observe the CLI only. Forked workers inherit the preload and have their own IPC channel.
if (!process.send) {
  let completedCases = 0;
  const fork = childProcess.fork;
  childProcess.fork = (...args) => {
    const forkedAfter = completedCases;
    const child = fork(...args);
    const send = child.send;
    child.send = function (message, ...rest) {
      if (message?.golden) {
        process.stderr.write(`eval-worker-forked-after ${forkedAfter}\n`);
        child.once('exit', () => { completedCases++; });
      }
      return send.call(this, message, ...rest);
    };
    return child;
  };
  syncBuiltinESMExports();
}
