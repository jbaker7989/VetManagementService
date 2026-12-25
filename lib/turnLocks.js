// MA-29: a chat or intake session runs one agent turn at a time. Model sessions live in this process, so the lock does too.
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
