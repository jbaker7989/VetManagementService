import { createMemoryState } from "./durableState.js";

// Fixed-window limiter; defaults to client IP. #139: windows live in the durable state's rate_windows table (one
// atomic upsert per request), so every replica shares them. scope keeps limiters on one state apart (chat, upload,
// rx). Without a state the windows stay in this process. The middleware is async.
export function createRateLimiter({ limit, windowMs, now = Date.now, keyFor = (req) => req.ip, state, scope = "default" }) {
  state ??= createMemoryState({ now });
  const clock = state.now ?? now; // windows are measured on the state's clock
  return async (req, res, next) => {
    const { count, resetAt, now: countedAt } = await state.hit(`${scope}:${keyFor(req, res)}`, windowMs);
    if (count > limit) {
      // #178 F5: the remaining time is measured on the clock resetAt came from (the hit's own transaction time).
      res.set("Retry-After", String(Math.max(1, Math.ceil((resetAt - (countedAt ?? clock())) / 1000))));
      res.status(429).json({ error: "Too many requests; slow down and try again shortly" });
      return;
    }
    next();
  };
}
