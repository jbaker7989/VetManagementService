---
name: vet-mcp
description: Local MCP (Model Context Protocol) server exposing the clinic's patient/visit records and intake workflow to external MCP clients (e.g. Claude Desktop). Use when a request needs the clinic's data reachable outside the Express chat UI, or when configuring an MCP client to talk to this clinic's data directly.
---

# Vet Clinic MCP Server

`server.js` in this folder is a local stdio MCP server that exposes the clinic's
patient and visit data directly to any MCP-speaking client. It reads/writes the
same JSON files as the Express front end (`../memory/patients.json` /
`visits.json`) via the same `../../lib/store.js`, so both stay in sync — there
is no separate database and no HTTP hop.

## What this is

- A **local stdio** MCP server: an MCP client launches it as a subprocess and
  talks to it over stdin/stdout. It is not a network service and has no
  authentication, and it is opt-in: nothing starts it unless you add it to an
  MCP client's config. It deliberately exposes no free-form chat tool, only the
  deterministic tools below. Do not wrap it in an HTTP/SSE transport without
  adding auth first, since its write tools have no access control of their own.
- Independent of `server.js` (the Express app) and `npm start` — it can run
  with or without the web UI running, since both go through the same
  `lib/store.js`.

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
action. Unlike chat-agent proposals, MCP writes are not held for approval.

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

- No auth: this server is meant to run locally, launched by a trusted MCP
  client. Anyone who can start it has full read/write access to clinic data.
- `upsert_patient` / `upsert_visit` / `bulk_intake` apply exactly what's passed
  — no ground-rule checking (e.g. "never guess a diagnosis"). That judgement is
  the caller's responsibility for these tools.
- IDs are stable and never reused, even for inactive/deceased patients — see
  `brain.md`.
