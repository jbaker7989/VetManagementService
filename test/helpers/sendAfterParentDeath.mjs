// #292 crash-window seam for tests only, loaded into an eval worker with `node --import`. When VET_TEST_SEND_MARKER is
// set, the worker's first process.send (its `ready` message) writes that marker file, then waits synchronously until its
// parent has died (its ppid changes) before sending. That is the window a pre-warmed spare is in when the CLI is
// SIGKILLed during the spare's last synchronous module evaluation: the channel still reads as connected, but the parent
// is gone, so the send fails (EPIPE).
import { writeFileSync } from 'node:fs';

const marker = process.env.VET_TEST_SEND_MARKER;
if (marker && typeof process.send === 'function') {
  const send = process.send;
  let held = false;
  process.send = function (...args) {
    if (!held) {
      held = true;
      const parent = process.ppid;
      writeFileSync(marker, String(process.pid));
      for (const end = Date.now() + 20000; process.ppid === parent && Date.now() < end;) { /* the parent is being killed */ }
    }
    return send.apply(this, args);
  };
}
