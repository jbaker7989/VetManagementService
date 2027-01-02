// #286 end-to-end (Docker): the managed replica stack's real proxy service from docker-compose.replicas.yml, started
// with its own entrypoint (deploy/replicas-proxy-start.sh) and mounts. nginx's own dump (`nginx -T`) of the running
// proxy shows the effective retry policy for the shipped base and for a tab- and CRLF-reformatted base; a base without
// the retry include stops the proxy with the start script's message before nginx starts. Only the proxy service runs
// (no app image, no database). Synthetic certificates and placeholder variables only; each project is removed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  POOL_INCLUDE, RETRY_INCLUDE, ROOT, activeText, directiveValues, inlineIncludes, read, reformat,
} from "./helpers/replicaProxyRender.js";

const has = (command, args) => { try { return spawnSync(command, args, { stdio: "ignore", timeout: 20_000 }).status === 0; } catch { return false; } };
const ready = has("docker", ["compose", "version"]) && has("docker", ["info"]) && has("openssl", ["version"]);
const composeFile = path.join(ROOT, "docker-compose.replicas.yml");

// Splits `nginx -T` output into its files and returns the default server config with its includes inlined.
function effectiveFromDump(dump) {
  const files = {};
  let current = null;
  for (const line of dump.split("\n")) {
    const header = /^# configuration file (\S+):$/.exec(line);
    if (header) { current = header[1]; files[current] = []; continue; }
    if (current) files[current].push(line);
  }
  const text = Object.fromEntries(Object.entries(files).map(([name, lines]) => [name, lines.join("\n")]));
  assert.ok(text["/etc/nginx/conf.d/default.conf"], `nginx -T lists the rendered default.conf: ${Object.keys(text)}`);
  return { files: text, conf: text["/etc/nginx/conf.d/default.conf"], effective: inlineIncludes(text["/etc/nginx/conf.d/default.conf"], text) };
}

async function withProxyProject(t, { base, retry } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-286-e2e-"));
  const project = `vet-286-${randomBytes(5).toString("hex")}`;
  const vars = path.join(dir, "compose.vars");
  const files = ["-f", composeFile];
  await writeFile(path.join(dir, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:localhost\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-config", path.join(dir, "openssl.cnf"),
    "-keyout", path.join(dir, "localhost-key.pem"), "-out", path.join(dir, "localhost.pem")], { stdio: "pipe" });
  await writeFile(path.join(dir, "app.vars"), "VET_MODE=development\n", { mode: 0o600 });
  // Placeholders only: the app, migrate and postgres services never start (`--no-deps proxy`).
  const placeholder = randomBytes(16).toString("hex");
  await writeFile(vars, [
    "IMAGE_REPO=vet-286-unused", "IMAGE_TAG=unused", `VET_APP_ENV_FILE=${path.join(dir, "app.vars")}`, `VET_PROXY_CERT_DIR=${dir}`,
    "VET_PROXY_BIND=127.0.0.1", "VET_PROXY_PORT=0", `VET_PG_OWNER_PASSWORD=${placeholder}`, `VET_PG_APP_PASSWORD=${placeholder}`,
    "DATABASE_URL=postgres://unused@unused/unused", "VET_PG_MIGRATE_URL=postgres://unused@unused/unused",
  ].join("\n") + "\n", { mode: 0o600 });
  if (base !== undefined || retry !== undefined) {
    const mounts = [];
    if (base !== undefined) {
      const file = path.join(dir, "base.conf");
      await writeFile(file, base);
      mounts.push(`      - ${file}:/etc/nginx/vet/replicas-proxy.conf:ro`);
    }
    if (retry !== undefined) {
      const file = path.join(dir, "retry.conf");
      await writeFile(file, retry);
      mounts.push(`      - ${file}:${RETRY_INCLUDE}:ro`);
    }
    await writeFile(path.join(dir, "override.yml"), `services:\n  proxy:\n    restart: "no"\n    volumes:\n${mounts.join("\n")}\n`);
    files.push("-f", path.join(dir, "override.yml"));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_)/.test(key)));
  const compose = (...args) => {
    const timeout = typeof args.at(-1) === "number" ? args.pop() : 180_000;
    return spawnSync("docker", ["compose", "--env-file", vars, "-p", project, ...files, ...args],
      { cwd: dir, env, encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024 });
  };
  t.after(async () => {
    // `compose run` containers are not always removed by `down` while they are still running; remove them first.
    const leftovers = spawnSync("docker", ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    if (leftovers.length) spawnSync("docker", ["rm", "-f", ...leftovers], { stdio: "ignore" });
    compose("down", "-v", "--remove-orphans");
    await rm(dir, { recursive: true, force: true });
  });
  return { compose };
}

async function runningDump(compose) {
  const up = compose("up", "-d", "--no-deps", "proxy");
  assert.equal(up.status, 0, up.stderr);
  let dump;
  for (let i = 0; i < 50; i++) {
    dump = compose("exec", "-T", "proxy", "nginx", "-T");
    if (dump.status === 0) break;
    await delay(200);
  }
  assert.equal(dump.status, 0, `${dump.stderr}\n${compose("logs", "proxy").stdout}`);
  assert.match(dump.stderr, /test is successful/);
  return effectiveFromDump(dump.stdout);
}

function assertManaged(label, { files, conf, effective }) {
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream"), ["error timeout http_503"], label);
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream_tries"), ["3"], label);
  assert.doesNotMatch(activeText(effective), /non_idempotent/, label);
  assert.equal(directiveValues(conf, "include").filter((value) => value === POOL_INCLUDE).length, 1, `${label}: managed pool include`);
  assert.ok(files[POOL_INCLUDE]?.includes("upstream vet_replicas {"), `${label}: the managed pool is loaded`);
  assert.deepEqual(directiveValues(conf, "upstream"), [], `${label}: no static pool in default.conf`);
  // The control listener's pool probe uses the same retry policy.
  const control = inlineIncludes(files["/etc/nginx/conf.d/replicas-control.conf"], files);
  assert.deepEqual(directiveValues(control, "proxy_next_upstream"), ["error timeout http_503"], `${label}: control listener`);
}

function twoProxyLocations(secondIncludes) {
  return read("deploy/replicas-proxy.conf").replace("    location @vet_updating {", [
    "    location = /secondary {",
    "        proxy_pass http://vet_replicas/readyz;",
    ...secondIncludes.map((include) => `        ${include}`),
    "    }",
    "    location @vet_updating {",
  ].join("\n"));
}

function assertLocationPolicy(conf, files, location) {
  const opening = `    location ${location} {\n`;
  const start = conf.indexOf(opening);
  assert.ok(start >= 0, `nginx -T lists location ${location}`);
  const end = conf.indexOf("\n    }", start + opening.length);
  assert.ok(end > start, `nginx -T lists the body of location ${location}`);
  const body = conf.slice(start + opening.length, end);
  assert.deepEqual(directiveValues(body, "include"), [RETRY_INCLUDE], location);
  const effective = inlineIncludes(body, files);
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream"), ["error timeout http_503"], location);
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream_tries"), ["3"], location);
}

if (ready) {
  test("#286 e2e AC2: the Compose proxy's effective config retries a draining replica's 503 three times, never non-idempotent", { timeout: 240_000 }, async (t) => {
    const { compose } = await withProxyProject(t);
    assertManaged("shipped base", await runningDump(compose));
  });

  test("#286 e2e AC3: a tab- and CRLF-reformatted base still runs with the managed retry policy", { timeout: 240_000 }, async (t) => {
    const base = reformat(read("deploy/replicas-proxy.conf"), "tabs-crlf");
    const { compose } = await withProxyProject(t, { base });
    assertManaged("tabs-crlf base", await runningDump(compose));
  });

  test("#286 e2e AC1/AC3: a base without the retry include stops the proxy with the start script's message", { timeout: 240_000 }, async (t) => {
    const base = read("deploy/replicas-proxy.conf").replace(`include ${RETRY_INCLUDE};`, "proxy_next_upstream error timeout;\n        proxy_next_upstream_tries 2;");
    const { compose } = await withProxyProject(t, { base });
    // A proxy that started nginx instead would keep running; 60 s is ample for the start script to refuse.
    const run = compose("run", "--rm", "--no-deps", "-T", "proxy", 60_000);
    assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /replicas-proxy-start: \/etc\/nginx\/vet\/replicas-proxy\.conf: .*must not set proxy_next_upstream/);
    assert.doesNotMatch(`${run.stdout}${run.stderr}`, /start worker process/, "nginx never started");
  });

  test("#304 e2e AC1: a quoted hash renders and passes nginx -t", { timeout: 240_000 }, async (t) => {
    const header = 'add_header X-Hash "a#b";';
    const base = read("deploy/replicas-proxy.conf").replace("proxy_buffering off;", header);
    const { compose } = await withProxyProject(t, { base });
    const dump = await runningDump(compose);
    assert.ok(dump.conf.includes(header), "nginx loaded the original quoted header");
    const check = compose("exec", "-T", "proxy", "nginx", "-t");
    assert.equal(check.status, 0, check.stderr);
  });

  test("#304 e2e AC1: the Compose proxy refuses non_idempotent after a quoted hash", { timeout: 120_000 }, async (t) => {
    const base = read("deploy/replicas-proxy.conf").replace(
      "proxy_buffering off;", 'add_header X-Hash "a#b"; proxy_next_upstream error non_idempotent;',
    );
    const { compose } = await withProxyProject(t, { base });
    const run = compose("run", "--rm", "--no-deps", "-T", "proxy", 20_000);
    assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /replicas-proxy-start: \/etc\/nginx\/vet\/replicas-proxy\.conf: .*non_idempotent/);
    assert.doesNotMatch(`${run.stdout}${run.stderr}`, /start worker process/);
  });

  for (const [label, edit, replacement, message] of [
    ["off", "error timeout http_503;", "off http_503;", /must not include off/],
    ["unlimited tries", "tries 3;", "tries 0;", /integer from 2 to 3/],
  ]) {
    test(`#304 e2e AC2: the Compose proxy refuses ${label}`, { timeout: 120_000 }, async (t) => {
      const retry = read("deploy/replicas-retry-managed.conf").replace(edit, replacement);
      const { compose } = await withProxyProject(t, { retry });
      const run = compose("run", "--rm", "--no-deps", "-T", "proxy", 20_000);
      assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /replicas-proxy-start: \/etc\/nginx\/vet\/replicas-retry\.conf: /);
      assert.match(run.stderr, message);
      assert.doesNotMatch(`${run.stdout}${run.stderr}`, /start worker process/);
    });
  }

  test("#305 e2e AC1: nginx -T shows the managed retry policy in each proxying location", { timeout: 240_000 }, async (t) => {
    const base = twoProxyLocations([`include ${RETRY_INCLUDE};`]);
    const { compose } = await withProxyProject(t, { base });
    const { conf, files } = await runningDump(compose);
    assertLocationPolicy(conf, files, "/");
    assertLocationPolicy(conf, files, "= /secondary");
    assertLocationPolicy(files["/etc/nginx/conf.d/replicas-control.conf"], files, "= /routed/readyz");
  });

  for (const [count, ac] of [[0, "AC1"], [2, "AC2"]]) {
    test(`#305 e2e ${ac}: the Compose proxy stops when the second proxying location has ${count} includes`, { timeout: 120_000 }, async (t) => {
      const base = twoProxyLocations(Array(count).fill(`include ${RETRY_INCLUDE};`));
      const { compose } = await withProxyProject(t, { base });
      const run = compose("run", "--rm", "--no-deps", "-T", "proxy", 20_000);
      assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /replicas-proxy-start: \/etc\/nginx\/vet\/replicas-proxy\.conf: location 2\b/);
      assert.ok(run.stderr.includes(`exactly once (found ${count})`), run.stderr);
      assert.doesNotMatch(`${run.stdout}${run.stderr}`, /start worker process/);
    });
  }
} else {
  test("#286 e2e skipped: needs Docker Compose and openssl", { skip: true }, () => {});
}
