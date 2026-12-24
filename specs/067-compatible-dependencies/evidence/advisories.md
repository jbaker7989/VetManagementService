# Resolved and residual advisories (#67, current main 0a342a7)

Derived from evidence/pre-fix-audit.json (byte-identical to specs/batch-37-40-67/evidence/baseline-audit.json) and evidence/post-fix-audit.json by evidence/advisory-delta.txt. 29 advisories resolved across 7 packages; 1 residual; 0 new.

## Resolved (29)

| Package | Advisory | Severity | Vulnerable range | Title |
| --- | --- | --- | --- | --- |
| @hono/node-server | GHSA-rmxm-3fg6-px4f | moderate | >=1.19.10 <2.1.3 | @hono/node-server: `serveStatic` decodes the request path a second time, leading to bypass of middleware on static paths |
| @hono/node-server | GHSA-jpvv-r467-5p4w | moderate | >=2.0.0 <2.1.6 | @hono/node-server: Backslash in the request path is parsed as a path separator, bypassing path-based access control at a reverse proxy |
| @hono/node-server | GHSA-qv5m-9pm6-hqp3 | moderate | >=2.0.0 <2.1.6 | @hono/node-server: Unhandled `ECONNRESET` on the socket during an asynchronous WebSocket upgrade crashes the process |
| @modelcontextprotocol/sdk | GHSA-22jm-h49p-29qw | high | >=1.24.0 <1.32.0 | MCP TypeScript SDK: Experimental tasks were not tied to the session that created them |
| @modelcontextprotocol/sdk | GHSA-46jr-4wx8-v453 | high | >=1.3.0 <1.32.0 | MCP TypeScript SDK: One HTTP request within the default size limit could exhaust server memory during validation |
| @modelcontextprotocol/sdk | GHSA-rvq5-wwqv-78pq | moderate | >=1.6.0 <1.32.0 | MCP TypeScript SDK: Server bearer authentication accepted tokens issued for another service |
| @modelcontextprotocol/sdk | GHSA-f897-62hf-6gxq | high | >=1.10.0 <1.30.1 | MCP TypeScript SDK: HTTP server transports and handlers did not limit request body size or JSON-RPC batch length |
| @modelcontextprotocol/sdk | GHSA-6prh-2h8m-c8cw | moderate | <1.32.0 | MCP TypeScript client SDK: HTTP client transports and OAuth requests followed cross-origin redirects and re-sent custom headers and request bodies |
| @modelcontextprotocol/sdk | GHSA-6qxp-vccf-f47h | high | >=1.12.0 <1.31.0 | MCP TypeScript SDK: OAuth client could send credentials to an authorization server chosen by the MCP server |
| body-parser | GHSA-27r3-jxmh-p828 | high | >=2.0.0 <2.4.0 | body-parser vulnerable to Denial of Service via trailing bytes after a compressed request body |
| fast-uri | GHSA-qw65-cvwx-89v3 | high | >=3.0.0 <3.1.7 | fast-uri vulnerable to authority injection via an unvalidated port in serialize |
| fast-uri | GHSA-58mr-gqgx-xq4g | high | =3.1.6 | fast-uri vulnerable to host confusion via an unclosed bracket in the URI authority |
| fast-uri | GHSA-hrr3-gc8f-f4qj | moderate | >=3.0.0 <3.1.8 | fast-uri vulnerable to inconsistent host case normalization via percent-encoded octets |
| fast-uri | GHSA-w74x-v6f9-j3xg | moderate | >=3.0.0 <3.1.9 | fast-uri vulnerable to URI scheme spoofing via percent-encoded scheme decoding |
| fast-uri | GHSA-xhq7-xmqj-769h | low | >=3.0.0 <3.1.9 | fast-uri vulnerable to improper path equivalence in relative reference normalization |
| fast-uri | GHSA-wjr9-j795-jxcr | moderate | >=3.1.3 <3.1.9 | fast-uri vulnerable to host confusion via unchecked WHATWG host canonicalization |
| fast-uri | GHSA-333x-w4r6-6crp | low | >=3.0.0 <3.1.9 | fast-uri vulnerable to scheme injection via an unescaped first-segment colon in suffix references |
| hono | GHSA-hxh3-vqpv-xpqv | moderate | <4.13.7 | hono/jsx renders plain strings unescaped in boundary components, leading to XSS |
| hono | GHSA-5r4p-p66f-jhc7 | moderate | >=4.12.4 <4.13.11 | Hono: `serveStatic` decodes the request path a second time, leading to bypass of middleware on static paths |
| hono | GHSA-4m76-xfj5-7975 | moderate | <4.13.16 | Hono: `mount()` and `app.mount()` can forward a path that bypasses middleware scoped inside the mount prefix |
| hono | GHSA-h7mg-cq63-vhpq | moderate | >=4.1.4 <=4.13.15 | Hono: RegExpRouter skips wildcard middleware for some route sets and for paths with an encoded line terminator |
| hono | GHSA-46wx-v44x-9hh2 | moderate | <4.13.16 | Hono: `csrf()` does not check requests sent by hyperlink auditing (`text/ping`) |
| hono | GHSA-4h7h-rv7c-7m2v | moderate | >=4.5.1 <=4.13.15 | Hono: `validator('form')` skips validation for `multipart/form-data` requests with extra parameters |
| hono | GHSA-3gg2-335m-rxc6 | low | >=3.12.0 <=4.13.15 | Hono: `css` helper does not escape a closing tag split between the template and an interpolated value, allowing HTML injection |
| hono | GHSA-fchq-xxfc-3c5m | low | <4.13.26 | Hono: AWS Lambda adapters put the `Host` header into the request URL without a check, leading to path confusion behind an Application Load Balancer |
| ip-address | GHSA-j6r3-76f7-8jcv | moderate | <=10.7.0 | ip-address: isInSubnet() and isHostInSubnet() compare addresses of different families as if they shared an address space, allowing an allowlist check to admit an address outside its range |
| ip-address | GHSA-h3mg-xc3c-68pw | moderate | <=10.7.0 | ip-address: Address6 builds a parse diagnostic proportional to the input with no length bound, allowing a single long string to stall or crash the process |
| ip-address | GHSA-rxp7-6hxx-x8q5 | moderate | <=10.7.3 | ip-address: Address6 matches a zone identifier in quadratic time ahead of its length limit, allowing a single long string to stall the process |
| minimatch | GHSA-3924-r96c-gp9w | low | >=11.0.6 <=11.0.9 | minimatch: Proto Key Bypasses Cache-Key Weighting in minimatch's Shared Matcher Cache |

## Residual (1, plus its parent entry)

| Package | Advisory | Severity | Vulnerable range | Title |
| --- | --- | --- | --- | --- |
| semver | GHSA-rfgr-cjwv-66j6 | moderate | >=7.0.0 <7.8.6 | node-semver has Regular Expression Denial of Service (ReDoS) in range parsing |

npm also lists `@earendil-works/pi-coding-agent` (moderate, >=0.79.4) only as the parent that depends on semver. Every pi-coding-agent release in ^1.10.0, including latest 1.11.0, pins `semver: "7.8.5"` exactly; the fixed 7.8.6 exists but cannot be reached without an `overrides` entry in package.json (shared file, out of #67 scope) or `npm audit fix --force`, which proposes the breaking downgrade to pi 0.79.3. Follow-up: wait for an upstream pi release pinning semver >=7.8.6, or Codex/owner decides on a package.json override. Severity moderate, below the high/critical audit gate; security/audit-allowlist.json is unchanged (21 historical entries, none for semver; no broadening) and the gate applies 0 exceptions after the patch.

Upstream note: main 87c31e0 (Dependabot #122/#123, merged by another actor) independently contains these 29 fixes with an identical production lock. Its package.json ranges are now pi ^1.11.0 and SDK ^1.32.3. pi 1.11.0 still pins semver 7.8.5, so the residual is unchanged.
