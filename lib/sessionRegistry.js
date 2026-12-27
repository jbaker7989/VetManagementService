import crypto from "node:crypto";
import { createMemoryState } from "./durableState.js";

// Session ids are issued here and nowhere else, so a client cannot choose (or
// guess) the id of another client's session. Ids expire after idleMs of
// touch() calls; agent-side cleanup of an expired id is lib/agentSession.js's
// own idle disposal, which uses the same TTL.
// #139: sessions live in the chat_sessions table of the durable state (lib/durableState.js), so they survive a
// restart and every replica sees the same sessions. All methods are async. Without a state they stay in memory.
const TABLE = "chat_sessions";

export function createSessionRegistry({ idleMs, now = Date.now, state = createMemoryState({ now }) }) {
  const valid = (id) => typeof id === "string" && id.length > 0 && id.length <= 128;
  async function has(id, owner = "browser") {
    if (!valid(id)) return false;
    return (await state.get(TABLE, id))?.owner === owner;
  }

  return {
    // #180 HA-04: the authority holding these sessions (null in memory), so the turn lease can check ownership in its
    // own transaction when it shares the authority.
    storedIn: state.authority ?? null,
    async issue(owner = "browser") {
      const id = crypto.randomBytes(16).toString("hex");
      await state.put(TABLE, { id, owner, data: {}, expiresAt: now() + idleMs });
      return id;
    },
    has,
    async isMachine(id) {
      if (!valid(id)) return false;
      return Boolean((await state.get(TABLE, id))?.owner?.startsWith("machine:"));
    },
    // True (and refreshes the idle timer) only for an issued, unexpired id.
    async touch(id, owner = "browser") {
      if (!valid(id)) return false;
      return state.touch(TABLE, id, { owner, expiresAt: now() + idleMs });
    },
  };
}
