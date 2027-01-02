// #286 unit: the managed replica proxy's retry policy is its own include, not a text edit of the HA-04 file. The start
// script's render keeps the pool include, adds no retry text, and refuses (with a message, writing nothing) a base or
// retry file it cannot vouch for. Runs the real deploy/replicas-proxy-start.sh with sh and awk; synthetic files only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  POOL_INCLUDE, RETRY_INCLUDE, activeText, directiveValues, inlineIncludes, read, renderManaged,
} from "./helpers/replicaProxyRender.js";

const base = read("deploy/replicas-proxy.conf");
const managedRetry = read("deploy/replicas-retry-managed.conf");
const ha04Retry = read("deploy/replicas-retry.conf");

test("#286 unit AC2: the rendered managed config retries a draining replica's 503 three times and never non-idempotent requests", () => {
  const { status, stderr, conf, leftovers } = renderManaged();
  assert.equal(status, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(leftovers, ["base.conf", "default.conf", "retry.conf"], "no temporary file is left behind");
  const effective = inlineIncludes(conf, { [RETRY_INCLUDE]: managedRetry });
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream"), ["error timeout http_503"]);
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream_tries"), ["3"]);
  assert.doesNotMatch(activeText(effective), /non_idempotent/, "#180: a POST that reached a replica is never resent");
  assert.deepEqual(directiveValues(conf, "include").filter((value) => value === POOL_INCLUDE), [POOL_INCLUDE]);
  assert.deepEqual(directiveValues(conf, "upstream"), [], "the static HA-04 pool is replaced by the managed pool include");
  assert.doesNotMatch(activeText(conf), /server app[12]:3000/);
  // Everything else in the HA-04 file is kept: TLS, headers, affinity map, proxy settings.
  for (const kept of ["listen 8443 ssl;", "map $http_x_vet_session $vet_affinity {", "proxy_pass http://vet_replicas;",
    "add_header Strict-Transport-Security $vet_hsts always;", "proxy_read_timeout 180s;"]) {
    assert.ok(conf.includes(kept), kept);
  }
});

test("#286 unit AC1: the managed retry policy is its own include, mounted by Compose over the HA-04 default", () => {
  // The base carries no retry directive of its own; it includes the policy file exactly once.
  assert.deepEqual(directiveValues(base, "proxy_next_upstream"), []);
  assert.deepEqual(directiveValues(base, "proxy_next_upstream_tries"), []);
  assert.deepEqual(directiveValues(base, "include"), [RETRY_INCLUDE]);
  // HA-04 on its own keeps its #180 policy; the managed stack adds http_503 and a third try.
  assert.deepEqual(directiveValues(ha04Retry, "proxy_next_upstream"), ["error timeout"]);
  assert.deepEqual(directiveValues(ha04Retry, "proxy_next_upstream_tries"), ["2"]);
  assert.deepEqual(directiveValues(managedRetry, "proxy_next_upstream"), ["error timeout http_503"]);
  assert.deepEqual(directiveValues(managedRetry, "proxy_next_upstream_tries"), ["3"]);
  for (const file of [ha04Retry, managedRetry]) assert.doesNotMatch(activeText(file), /non_idempotent/);
  // The readiness probe through the pool uses the same policy file as staff traffic.
  const control = read("deploy/replicas-control.conf");
  assert.deepEqual(directiveValues(control, "proxy_next_upstream"), []);
  assert.deepEqual(directiveValues(control, "include"), [RETRY_INCLUDE]);
  // Compose mounts the managed policy at the include path; the start script edits no retry text.
  const compose = read("docker-compose.replicas.yml");
  assert.match(compose, new RegExp(`- \\./deploy/replicas-retry-managed\\.conf:${RETRY_INCLUDE.replaceAll(".", "\\.")}:ro\\n`));
  const script = read("deploy/replicas-proxy-start.sh");
  assert.doesNotMatch(script, /(^|[^a-z])g?sub\(|(^|\s)sed\s/, "no text substitution in the start script");
  assert.doesNotMatch(script, /print[^\n]*(proxy_next_upstream|http_503)|tries 3/, "the start script never writes retry values; they live only in the include");
});

test("#286 unit AC1: the start script refuses, with a message and no output, a base or retry file it cannot vouch for", () => {
  const cases = [
    ["inline retry directive in the base", { base: base.replace("proxy_buffering off;", "proxy_buffering off;\n        proxy_next_upstream error;") },
      /must not set proxy_next_upstream/],
    ["inline tries directive in the base", { base: base.replace("proxy_buffering off;", "proxy_buffering off; proxy_next_upstream_tries 5;") },
      /must not set proxy_next_upstream/],
    ["retry include removed", { base: base.replace(`include ${RETRY_INCLUDE};`, "") }, /include .*replicas-retry\.conf.* exactly once \(found 0\)/],
    ["retry include commented out", { base: base.replace(`include ${RETRY_INCLUDE};`, `# include ${RETRY_INCLUDE};`) }, /exactly once \(found 0\)/],
    ["retry include duplicated", { base: base.replace(`include ${RETRY_INCLUDE};`, `include ${RETRY_INCLUDE};\n        include ${RETRY_INCLUDE};`) },
      /exactly once \(found 2\)/],
    ["pool block missing", { base: base.replace("upstream vet_replicas {", "upstream other_pool {") }, /upstream vet_replicas \{.* exactly once \(found 0\)/],
    ["pool block duplicated", { base: base.replace("upstream vet_replicas {", "upstream vet_replicas {\n}\nupstream vet_replicas {") },
      /exactly once \(found 2\)/],
    ["pool block never closed", { base: base.slice(0, base.indexOf("upstream vet_replicas {")) + "upstream vet_replicas {\n    server app1:3000;\n" },
      /is not closed/],
    ["non_idempotent in the base", { base: base.replace("proxy_buffering off;", "proxy_buffering off;\n        # ok\n        set $x non_idempotent;") },
      /non_idempotent/],
    ["non_idempotent in the retry file", { retry: managedRetry.replace("http_503;", "http_503 non_idempotent;") }, /non_idempotent/],
    ["retry file without http_503", { retry: ha04Retry }, /http_503/],
    ["retry file with two policies", { retry: `${managedRetry}\nproxy_next_upstream error;\n` }, /exactly one proxy_next_upstream/],
    ["retry file without tries", { retry: managedRetry.replace(/^\s*proxy_next_upstream_tries.*$/m, "") }, /exactly one proxy_next_upstream_tries/],
    ["retry file missing", { retry: null }, /retry\.conf/],
  ];
  for (const [label, input, message] of cases) {
    const { status, stderr, conf, leftovers } = renderManaged(input);
    assert.notEqual(status, 0, `${label}: refused`);
    assert.match(stderr, /^replicas-proxy-start: /m, `${label}: a labelled message`);
    assert.match(stderr, message, `${label}: ${stderr}`);
    assert.equal(conf, null, `${label}: no default.conf is written`);
    assert.ok(!leftovers.some((name) => name.startsWith("default.conf")), `${label}: no partial file: ${leftovers}`);
  }
});

const withHeader = (header) => base.replace("proxy_buffering off;", header);

for (const [label, header] of [
  ["double quotes", 'add_header X "a#b";'],
  ["single quotes", "add_header X 'a#b';"],
  ["escaped double quote", String.raw`add_header X "a\"#b";`],
  ["escaped single quote", String.raw`add_header X 'a\'#b';`],
]) {
  test(`#304 unit AC1: a hash inside ${label} cannot hide an unsafe directive`, () => {
    const { status, stderr, conf } = renderManaged({
      base: withHeader(`${header} proxy_next_upstream error non_idempotent;`),
    });
    assert.equal(status, 1, stderr);
    assert.match(stderr, /^replicas-proxy-start: .*base\.conf: .*non_idempotent/m);
    assert.equal(conf, null);
  });
}

test("#304 unit AC1: a real comment after a quoted hash stays a comment", () => {
  const line = 'add_header X "a#b"; # proxy_next_upstream error non_idempotent;';
  const { status, stderr, conf } = renderManaged({ base: withHeader(line) });
  assert.equal(status, 0, stderr);
  assert.ok(conf.includes(line));
});

for (const [label, line, expected] of [
  ["off mixed with a retry condition", "proxy_next_upstream off http_503;", /must not include off/],
  ["quoted uppercase off", 'proxy_next_upstream http_503 "OFF";', /must not include off/],
  ["off alone", "proxy_next_upstream off;", /must not include off/],
  ["http_503 in another statement", 'proxy_next_upstream error; add_header X "use http_503 here";', /must include http_503/],
]) {
  test(`#304 unit AC2: the retry file rejects ${label}`, () => {
    const retry = managedRetry.replace("proxy_next_upstream error timeout http_503;", line);
    const { status, stderr, conf } = renderManaged({ retry });
    assert.equal(status, 1, stderr);
    assert.match(stderr, /^replicas-proxy-start: .*retry\.conf: /m);
    assert.match(stderr, expected);
    assert.equal(conf, null);
  });
}

for (const value of ["0", "1", "4", "2.5", "x", "+2", "2 3"]) {
  test(`#304 unit AC2: rejects proxy_next_upstream_tries ${value}`, () => {
    const retry = managedRetry.replace("tries 3;", `tries ${value};`);
    const { status, stderr, conf } = renderManaged({ retry });
    assert.equal(status, 1, stderr);
    assert.match(stderr, /^replicas-proxy-start: .*retry\.conf: .*integer from 2 to 3/m);
    assert.equal(conf, null);
  });
}

test("#304 unit AC2: rejects repeated tries directives on the same line", () => {
  const retry = managedRetry.replace("tries 3;", "tries 3; proxy_next_upstream_tries 2;");
  const { status, stderr, conf } = renderManaged({ retry });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /exactly one proxy_next_upstream_tries directive \(found 2\)/);
  assert.equal(conf, null);
});

test("#304 unit AC2: accepts decimal tries of 2 and 3", () => {
  for (const value of ["2", "3", "02"]) {
    const { status, stderr } = renderManaged({ retry: managedRetry.replace("tries 3;", `tries ${value};`) });
    assert.equal(status, 0, stderr);
  }
});

function withSecondLocation(body) {
  return base.replace("    location @vet_updating {",
    `    location = /secondary {\n        ${body.join("\n        ")}\n    }\n\n    location @vet_updating {`);
}

const retryIncludeLine = `include ${RETRY_INCLUDE};`;

test("#305 unit AC1: accepts two proxying locations with one include each", () => {
  const { status, stderr, conf } = renderManaged({
    base: withSecondLocation(["proxy_pass http://vet_replicas;", retryIncludeLine]),
  });
  assert.equal(status, 0, stderr);
  assert.deepEqual(directiveValues(conf, "include").filter((value) => value === RETRY_INCLUDE),
    [RETRY_INCLUDE, RETRY_INCLUDE]);
});

for (const [count, ac] of [[0, "AC1"], [2, "AC2"]]) {
  test(`#305 unit ${ac}: rejects a second proxying location with ${count} retry includes`, () => {
    const { status, stderr, conf, leftovers } = renderManaged({
      base: withSecondLocation(["proxy_pass http://vet_replicas;", ...Array(count).fill(retryIncludeLine)]),
    });
    assert.equal(status, 1, stderr);
    assert.match(stderr, /^replicas-proxy-start: .*base\.conf: location 2\b/m);
    assert.ok(stderr.includes(`exactly once (found ${count})`), stderr);
    assert.equal(conf, null);
    assert.deepEqual(leftovers, ["base.conf", "retry.conf"]);
  });
}

test("#305 unit AC1: rejects a retry include in a location proxying to a different upstream", () => {
  const { status, stderr, conf } = renderManaged({
    base: withSecondLocation(["proxy_pass http://vet_replicas_other;", retryIncludeLine]),
  });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /location 2\b.*retry include.*location that proxies to vet_replicas/);
  assert.equal(conf, null);
});

test("#305 unit AC1: a server-level retry include cannot satisfy a location", () => {
  const input = base.replace(retryIncludeLine, "").replace("server_name localhost;", `server_name localhost;\n    ${retryIncludeLine}`);
  const { status, stderr, conf } = renderManaged({ base: input });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /retry include is outside any location/);
  assert.match(stderr, /location 1\b.*exactly once \(found 0\)/);
  assert.equal(conf, null);
});

test("#305 unit AC1: a nested location does not inherit the parent's counted include", () => {
  const input = base.replace("proxy_buffering off;",
    'add_header X-Brace "} # {"; # }\n        location /nested { proxy_pass http://vet_replicas; }');
  const { status, stderr, conf } = renderManaged({ base: input });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /location 2\b.*exactly once \(found 0\)/);
  assert.equal(conf, null);
});

test("#305 unit AC1: a retry include in a child if block cannot satisfy its location", () => {
  const input = base.replace(retryIncludeLine, `if ($request_method = GET) {\n            ${retryIncludeLine}\n        }`);
  const { status, stderr, conf } = renderManaged({ base: input });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /location 1\b.*retry include must be directly inside/);
  assert.equal(conf, null);
});
