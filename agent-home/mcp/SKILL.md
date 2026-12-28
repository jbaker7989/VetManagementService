---
name: vet-mcp
description: Local MCP (Model Context Protocol) server exposing the clinic's patient/visit records and intake workflow to external MCP clients (e.g. Claude Desktop). Use when a request needs the clinic's data reachable outside the Express chat UI, or when configuring an MCP client to talk to this clinic's data directly.
---

# Vet Clinic MCP Server

`server.js` in this folder is a local stdio MCP server that exposes the clinic's
patient and visit tools to MCP-speaking clients. Reads and structured bulk intake
use the same storage authority as the Express app. Every write needs a clinic
identity (`VET_CLINIC_ID`), in every mode: upserts go over HTTP to the running
app's staff approval gate and wait for a decision. There is no direct-write mode.

## What this is

- A **local stdio** MCP server: an MCP client launches it as a subprocess and
  talks to it over stdin/stdout. It is not a network service and has no
  network listener, and it is opt-in: nothing starts it unless you add it to an
  MCP client's config. It deliberately exposes no free-form chat tool, only the
  deterministic tools below. Do not wrap it in an HTTP/SSE transport without
  adding authentication first. Every tool checks its configured permission.
- Upserts require `server.js` (the Express app) running so staff can review them.
  API failures return tool errors and never cause a direct write.

## Tools exposed

| Tool | Purpose |
|---|---|
| `list_patients` | List patients as id, pet name, species and owner first name only (max 50). |
| `find_patient` | Look up one patient by `id`, or by `name` (+ optional `ownerName` to disambiguate). Owner phone, email and address are withheld. |
| `upsert_patient` | Create (omit `id`) or update (pass `id`) a patient record. |
| `list_visits` | List visits (max 50), optionally filtered by `patientId`. |
| `upsert_visit` | Create (omit `id`) or update (pass `id`) a visit. `treatmentLog`/`medications` entries are appended; `costs` replaces the list (each line needs a `type`; mark the vet's fee `vet-fee`), the server adds the office charge (10% of vet fee, configurable via `OFFICE_CHARGE_RATE`), and `totalCost` is recomputed. |
| `bulk_intake` | Create/update many patients at once from raw CSV or JSON text. Rows are validated against the patient schema (invalid rows are rejected and reported) and written by code — no interpretation, so field names must already match the schema below. |

The `upsert_patient` and `upsert_visit` field names, enums, and the append/replace
semantics for visit sub-lists come straight from the schemas and workflows in
[`../brain/brain.md`](../brain/brain.md) — read that file rather than duplicating
the schema here.

Read results and `upsert_patient` results go through the same redaction as the chat
agent (`../../lib/modelViews.js`): owner contact details can be written but never
read back. Full contact info is only available from the web UI's "Show contact info"
action. Scoped upserts return `status: approved`, `rejected`, `expired` or `failed`.
Pending proposals show `source: integration` in the staff review queue. Only the
linked prescribing veterinarian can approve a prescription; the existing DEA
block also applies. The machine credential cannot make approval decisions.

## Clinic setup and permissions

Configure the same `VET_CLINIC_ID` and absolute `VET_DATA_DIR` as the web app, plus
the stable `VET_MCP_INTEGRATION_ID`. Set `VET_MCP_API_URL` to the app's HTTP(S)
origin (for example `http://127.0.0.1:3000`) and `VET_MCP_API_TOKEN` to its existing
machine bearer credential. Register that token's SHA-256 digest in the web app's
`VET_API_CLIENTS` with the matching integration ID, explicit `propose` scope and
an expiry in Unix seconds (`exp`, required on every production record):

```json
[{"id":"clinic-mcp","sha256":"<64 lowercase hex characters>","permissions":["propose"],"exp":1800000000}]
```

The web credential's `propose` scope is opt-in; `upload` and `read` do not imply it.
Supply tokens through runtime secrets, never command arguments, logs or checked-in
configuration. The API origin must be allowed by the web app's existing host guard.
Use HTTPS when it is not a local/private transport. Redirects are refused.

`VET_MCP_PERMISSIONS` is a validated comma list, default `read,upload,propose`:

| Permission | Tools |
|---|---|
| `read` | `list_patients`, `find_patient`, `list_visits` |
| `upload` | `bulk_intake` |
| `propose` | `upsert_patient`, `upsert_visit` |

Missing permissions produce tool errors and durable `denied` workflow outcomes
with reason `permission_denied`. Scoped bulk intake skips any row supplying
`isActive`, `deathDate`, `medications` or `costs`. It also skips a row that updates
an existing patient and changes its `weightKg` (weight drives Rx dosing) or the
owner's `phone`, `email` or `address`, compared with the current record: re-sending
the current value is not a change, and a new patient may supply them. Skipped rows
are reported by original row number as needing a staff proposal. Submit those
changes using an upsert tool.

The app retains terminal outcomes for ten minutes after settlement and caps the
outcome cache at 1,000 entries. The client polls with capped backoff for at most
five minutes plus ten seconds. A transport timeout leaves the staff decision
authoritative; check the staff queue before retrying a change. Pending proposals
are in-process: restarting the web app loses their HTTP outcome lookup; no
unapproved write is applied.

## No clinic identity: writes are refused

Without `VET_CLINIC_ID`, `upsert_patient`, `upsert_visit` and `bulk_intake` are
refused in every `VET_MODE` (development included), with a tool error naming the
replacement and a durable `denied` workflow outcome (reason `unauthenticated`).
Nothing is saved, and bulk content is not parsed. Reads keep working.

`VET_MCP_DIRECT_WRITES` was removed in round 11 (DEP-03,
[#208](https://github.com/jbaker7989/VetManagementService/issues/208)). If it is
set, the MCP server logs one startup error to stderr naming the replacement and
ignores it. Remove it from your environment.

## Local development

Local development uses the same path as a clinic: clinic-scoped proposals with a
local machine credential, approved by a signed-in staff member. Use synthetic
data only.

1. **Pick a local clinic ID and data directory**, for example
   `VET_CLINIC_ID=local-dev` and an absolute `VET_DATA_DIR`. The web app and the
   MCP server must use the same values (the first start binds the volume to that
   clinic; an unscoped process then refuses to start on it). Neither server reads
   legacy `patients.json`/`visits.json` or `.clinic-id`: to load synthetic legacy
   JSON, stop both and run `npm run migrate:legacy-json -- --source <dir>` first
   (for example `--source test/fixtures/legacy-json` with
   `VET_CLINIC_ID=synthetic-clinic`).
2. **Make a local machine credential.** Generate a token and its digest, and keep
   the token out of git and shell history files:

   ```bash
   token=$(openssl rand -hex 32)
   printf %s "$token" | shasum -a 256 | cut -d' ' -f1   # the sha256 for VET_API_CLIENTS
   ```

3. **Start the web app** with `VET_MODE=development`, the clinic ID and data
   directory, a development OIDC issuer (`VET_OIDC_ISSUER`, `VET_OIDC_CLIENT_ID`,
   `VET_OIDC_REDIRECT_URI`), a `VET_STAFF_MEMBERS` entry for yourself, and
   `VET_API_CLIENTS` with the digest and the `propose` scope:

   ```json
   [{"id":"local-mcp","sha256":"<digest from step 2>","permissions":["propose"]}]
   ```

   A clinic-scoped web app always needs staff sign-in, in development too.
4. **Configure the MCP client's environment** for `agent-home/mcp/server.js`:
   `VET_MODE=development`, the same `VET_CLINIC_ID` and `VET_DATA_DIR`,
   `VET_MCP_INTEGRATION_ID=local-mcp`, `VET_MCP_API_URL=http://127.0.0.1:3000`
   and `VET_MCP_API_TOKEN` set to the token. The server checks the token's
   identity against the app at startup.
5. **Sign in to the web app** as the staff member. MCP upserts appear in the
   review queue with `source: integration`; the tool call returns once you
   approve or reject. Ordinary bulk intake commits validated rows directly under
   the `upload` permission, as in a clinic.

## Requirements

- Node 24 (see `package.json`'s `engines`).
- `npm install` in the repo root (adds `@modelcontextprotocol/sdk` and `zod`).

## Running it

Start it directly to confirm it launches:

```bash
node agent-home/mcp/server.js
```

It will sit waiting on stdin — that's expected for a stdio server. Exit with Ctrl+C.

To inspect/exercise it interactively:

```bash
npx @modelcontextprotocol/inspector node agent-home/mcp/server.js
```

### Claude Desktop config

Add an entry to `claude_desktop_config.json`'s `mcpServers`:

```json
{
  "mcpServers": {
    "vet-clinic": {
      "command": "node",
      "args": ["agent-home/mcp/server.js"],
      "cwd": "/Users/jbaker/Development/VetManagementSystem/vet-agent-build"
    }
  }
}
```

## Safety notes

- Launch only from a trusted local client and protect the host's storage and
  environment. Permissions are host configuration, never model-supplied identity.
- Staff must review every upsert before records change. Clinic-scoped structured
  intake still commits validated rows directly, excluding the sensitive fields above;
  without a clinic identity it is refused.
- IDs are stable and never reused, even for inactive/deceased patients — see
  `brain.md`.
