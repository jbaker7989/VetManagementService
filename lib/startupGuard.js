// #190 K1: imported first by server.js. When server.js is the process entry point, the operating mode and the
// production staff-identity and storage (#211) settings are checked before any other module loads (some validate configuration at
// import time), so every reason is reported at once and nothing starts. Imported as a library (tests), it does nothing.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertOperatingMode } from "./startupChecks.js";
import { logError } from "./log.js";

const SERVER = fileURLToPath(new URL("../server.js", import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === SERVER) {
  try {
    assertOperatingMode(process.env, { storage: true }); // #211: production storage is PostgreSQL only
  } catch (error) {
    logError(error.expose ? error.message : "Startup configuration is invalid");
    process.exit(1);
  }
}
