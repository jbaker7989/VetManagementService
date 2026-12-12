// Imported FIRST by the MCP stdio server. stdout is the MCP protocol channel: any console output from
// this process or the shared libraries (e.g. intake progress lines) goes to stderr as diagnostics instead,
// and dotenv is loaded quietly so it cannot print a banner on stdout either.
import dotenv from "dotenv";

const toStderr = (...args) => console.error(...args);
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;
dotenv.config({ quiet: true });
