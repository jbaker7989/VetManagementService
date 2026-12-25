// Fixed-window, in-memory limiter. Not shared across processes; defaults to client IP.
export function createRateLimiter({ limit, windowMs, now = Date.now, keyFor = (req) => req.ip }) {
  const windows = new Map(); // key -> { count, resetAt }

  return (req, res, next) => {
    const t = now();
    for (const [key, window] of windows) if (window.resetAt <= t) windows.delete(key);

    const key = keyFor(req, res);
    const window = windows.get(key) ?? { count: 0, resetAt: t + windowMs };
    windows.set(key, window);
    if (++window.count > limit) {
      res.set("Retry-After", String(Math.ceil((window.resetAt - t) / 1000)));
      res.status(429).json({ error: "Too many requests; slow down and try again shortly" });
      return;
    }
    next();
  };
}
