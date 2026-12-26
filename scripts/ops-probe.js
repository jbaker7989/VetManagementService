#!/usr/bin/env node
// #188 OBS-03: the operations probe for alerting (lib/opsProbe.js; docs/devops/slo-alerts.md#ops-probe).
//   node scripts/ops-probe.js --config <probe.json> [--listen 127.0.0.1:9469]   serve /metrics for job "vetscribe-probe"
//   node scripts/ops-probe.js --config <probe.json> --once                      run every check once and print the
//                                                                               exposition (node_exporter textfile)
// Verification commands run with this process's environment (for example the archive operator identity for
// `scripts/archive.js verify`); their output is discarded and only the exit status is reported.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { ProbeConfigError, createOpsProbe, parseProbeConfig, startProbeServer } from "../lib/opsProbe.js";

const USAGE = "Usage: node scripts/ops-probe.js --config <probe.json> [--listen <host:port> | --once]";

async function main() {
  const { values } = parseArgs({ options: { config: { type: "string" }, listen: { type: "string", default: "127.0.0.1:9469" }, once: { type: "boolean", default: false } } });
  if (!values.config) throw new ProbeConfigError(USAGE);
  let raw;
  try { raw = JSON.parse(await readFile(values.config, "utf8")); } catch { throw new ProbeConfigError("Ops probe config is not readable JSON"); }
  const probe = createOpsProbe({ config: parseProbeConfig(raw) });
  if (values.once) {
    await probe.runDue();
    process.stdout.write(probe.exposition());
    return;
  }
  const listen = /^(.+):(\d{1,5})$/.exec(values.listen);
  if (!listen) throw new ProbeConfigError(USAGE);
  const server = await startProbeServer({ probe, host: listen[1].replace(/^\[|\]$/g, ""), port: Number(listen[2]) });
  console.log(`ops probe listening on ${values.listen}`);
  const stop = async () => { await server.close(); process.exit(0); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((error) => {
  console.error(`ops probe: ${error instanceof ProbeConfigError ? error.message : "failed to start"}`);
  process.exitCode = 2;
});
