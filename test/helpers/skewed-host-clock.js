// #178 HA-02 e2e only: loaded with `node --import`, it shifts this process's Date.now() by HA02_HOST_SKEW_MS, so a real
// server.js process runs on a host clock that disagrees with the database.
const offset = Number(process.env.HA02_HOST_SKEW_MS ?? 0);
const real = Date.now.bind(Date);
Date.now = () => real() + offset;
