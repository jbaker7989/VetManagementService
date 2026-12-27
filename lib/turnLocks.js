// MA-29: a chat or intake session runs one agent turn at a time. #180 HA-04: production turns use the durable turn lease
// (lib/turnLeases.js), so two replicas cannot run turns for one session; this in-process lock remains only for app
// doubles and evaluation runs that have no storage authority (createMemoryTurnLeases).
export function createTurnLocks() {
  const busy = new Set();
  return {
    // Returns a release function, or null when a turn is already running.
    acquire(context, sessionId) {
      const key = `${context}:${sessionId}`;
      if (busy.has(key)) return null;
      busy.add(key);
      let held = true;
      return () => { if (held) { held = false; busy.delete(key); } };
    },
  };
}
