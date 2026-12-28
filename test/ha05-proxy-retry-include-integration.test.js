// #286 integration: the start script's render over a whitespace-reformatted HA-04 base (tabs, two spaces, deeper
// indentation, extra blank lines, CRLF, trailing blanks) and over comments that mimic its anchors still yields the
// managed retry policy and the pool include, or fails loudly. Real sh and awk processes on temp files; synthetic only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  POOL_INCLUDE, RETRY_INCLUDE, activeText, directiveValues, inlineIncludes, read, reformat, renderManaged,
} from "./helpers/replicaProxyRender.js";

const base = read("deploy/replicas-proxy.conf");
const managedRetry = read("deploy/replicas-retry-managed.conf");

function assertManaged(label, conf, retry = managedRetry) {
  const effective = inlineIncludes(conf, { [RETRY_INCLUDE]: retry });
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream"), ["error timeout http_503"], label);
  assert.deepEqual(directiveValues(effective, "proxy_next_upstream_tries"), ["3"], label);
  assert.doesNotMatch(activeText(effective), /non_idempotent/, label);
  assert.equal(directiveValues(conf, "include").filter((value) => value === POOL_INCLUDE).length, 1, `${label}: one pool include`);
  assert.deepEqual(directiveValues(conf, "upstream"), [], `${label}: no static pool`);
  assert.doesNotMatch(activeText(conf), /server app[12]:3000/, label);
}

test("#286 integration AC2/AC3: reformatted bases and retry files still render the managed retry policy and pool include", () => {
  const styles = ["tabs", "two-spaces", "deep-indent", "blank-lines", "crlf", "trailing-blanks", "tabs-crlf"];
  for (const style of styles) {
    const reformatted = reformat(base, style);
    assert.notEqual(reformatted, base, style);
    for (const [retryLabel, retry] of [["shipped retry", managedRetry], [`${style} retry`, reformat(managedRetry, style)]]) {
      const { status, stderr, conf } = renderManaged({ base: reformatted, retry });
      assert.equal(status, 0, `${style} base, ${retryLabel}: ${stderr}`);
      assertManaged(`${style} base, ${retryLabel}`, conf, retry);
    }
  }
});

test("#286 integration AC3: comments that mimic the anchors are ignored, and two location blocks keep one policy", () => {
  const decoys = base
    .replace("upstream vet_replicas {", "# upstream vet_replicas {\n#   proxy_next_upstream error timeout non_idempotent;\n# }\nupstream vet_replicas {")
    .replace(`include ${RETRY_INCLUDE};`, `include ${RETRY_INCLUDE}; # proxy_next_upstream_tries 9;\n        # include ${RETRY_INCLUDE};`)
    .replace("    location / {", "    location = /synthetic-static {\n        return 204;\n    }\n\n    location / {");
  const { status, stderr, conf } = renderManaged({ base: decoys });
  assert.equal(status, 0, stderr);
  assertManaged("decoys", conf);
  assert.ok(conf.includes("# upstream vet_replicas {"), "comments are kept verbatim");
});

test("#286 integration AC1/AC3: a base shape the render cannot vouch for fails loudly instead of rendering silently", () => {
  const cases = [
    ["brace on its own line", base.replace("upstream vet_replicas {", "upstream vet_replicas\n{"), /upstream vet_replicas \{.* exactly once \(found 0\)/],
    ["one-line pool block", base.replace(/upstream vet_replicas \{[^}]*\}/, "upstream vet_replicas { server app1:3000; }"), /exactly once \(found 0\)/],
    ["retry directives inlined again (the pre-#286 shape)", base.replace(`include ${RETRY_INCLUDE};`,
      "proxy_next_upstream error timeout;\n        proxy_next_upstream_tries 2;"), /must not set proxy_next_upstream/],
    ["reformatted and inlined", reformat(base.replace(`include ${RETRY_INCLUDE};`, "proxy_next_upstream error timeout;"), "tabs-crlf"),
      /must not set proxy_next_upstream/],
  ];
  for (const [label, input, message] of cases) {
    const { status, stderr, conf } = renderManaged({ base: input });
    assert.equal(status, 1, `${label}: exit 1`);
    assert.match(stderr, message, `${label}: ${stderr}`);
    assert.match(stderr, /replicas-proxy-start: .*base\.conf: /, `${label}: names the file`);
    assert.equal(conf, null, `${label}: no default.conf`);
  }
});
