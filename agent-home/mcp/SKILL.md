---
name: vet-mcp
description: Local MCP (Model Context Protocol) server exposing the clinic's patient/visit records and intake workflow to external MCP clients (e.g. Claude Desktop). Use when a request needs the clinic's data reachable outside the Express chat UI, or when configuring an MCP client to talk to this clinic's data directly.
---

# Vet Clinic MCP Server

`server.js` in this folder is a local stdio MCP server that exposes the clinic's
patient and visit tools to MCP-speaking clients. Reads and structured bulk intake
use the same SQLite storage authority as the Express app. In clinic-scoped mode,
upserts go over HTTP to the running app's staff approval gate and wait for a decision.

## What this is

- A **local stdio** MCP server: an MCP client launches it as a subprocess and
  talks to it over stdin/stdout. It is not a network service and has no
  network listener, and it is opt-in: nothing starts it unless you add it to an
  MCP client's config. It deliberately exposes no free-form chat tool, only the
  deterministic tools below. Do not wrap it in an HTTP/SSE transport without
  adding authentication first. Every tool checks its configured permission.
- Clinic-scoped upserts require `server.js` (the Express app) running so staff
  can review them. API failures return tool errors and never cause a direct write.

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
`VET_API_CLIENTS` with the matching integration ID and explicit `propose` scope:

```json
[{"id":"clinic-mcp","sha256":"<64 lowercase hex characters>","permissions":["propose"]}]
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
`isActive`, `deathDate`, `medications` or `costs`, and reports the original row
number as needing a staff proposal. Submit those changes using an upsert tool.

The app retains terminal outcomes for ten minutes after settlement and caps the
outcome cache at 1,000 entries. The client polls with capped backoff for at most
five minutes plus ten seconds. A transport timeout leaves the staff decision
authoritative; check the staff queue before retrying a change. Pending proposals
are in-process: restarting the web app loses their HTTP outcome lookup; no
unapproved write is applied.

## Local development opt-in

Without `VET_CLINIC_ID`, upserts are refused by default. For development only,
`VET_MCP_DIRECT_WRITES=true` enables direct upserts and logs a startup warning to
stderr. It has no effect in clinic-scoped mode. Reads and ordinary structured
intake remain available according to their tool permissions.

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
- Staff must review scoped upserts before records change. Ordinary structured
  intake still commits validated rows directly, excluding the sensitive fields above.
- IDs are stable and never reused, even for inactive/deceased patients — see
  `brain.md`.
