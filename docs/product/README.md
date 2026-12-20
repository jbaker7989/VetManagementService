# Product Documentation — VetManagementService

**Working product name:** VetScribe (AI clinic co‑pilot for veterinary practices)
**Document owner:** Jason Baker (Principal / Senior Technical Product Manager)
**Last updated:** 2026-12-20
**Status:** Productization plan. The codebase is a working multi-agent MVP: a clinic agent, a prescription recommendation agent, durable audit, and staff sign-in.

---

## How to read this

This folder is the product-management record for VetManagementService. The
running code in this repo is a **demonstration-grade MVP**: an agentic intake
and treatment tracker (the "Clinic Agent") grounded on `agent-home/brain/brain.md`,
exposed through an Express chat UI and a local MCP server, with a typed tool
layer that keeps the LLM off the filesystem and shell. A second agent, the
**prescription recommendation agent**, gives veterinarians FDA-approved drug
options through **Ask Rx**. Every citation and quote it gives is checked in code
against a bundled FDA CVM catalog, and twice-yearly automatic refreshes of that
catalog are planned (feature #95).

These documents take the next step: they lay out **how this MVP becomes a
product** — the strategy, the plan, and the launch — written the way a Principal
PM would document it for a cross-functional team and executive stakeholders.

Each document states its own assumptions and the open questions that still need
an answer. Where a claim depends on a decision no one has made yet, it is
flagged **[ASSUMPTION]** or **[OPEN QUESTION]** rather than asserted as fact.

## Document map

### 1. Strategy & Vision — *why we are building this, and what winning looks like*
| Doc | Purpose |
|---|---|
| [Vision](01-strategy-and-vision/vision.md) | The 3-year north star and the change we want to create |
| [Product Strategy](01-strategy-and-vision/product-strategy.md) | Where we play, how we win, the wedge, and the moat |
| [Market & Competitive Landscape](01-strategy-and-vision/market-and-competitive-landscape.md) | TAM/SAM/SOM, incumbents, and our differentiation |
| [MRD: Market Requirements](01-strategy-and-vision/mrd-market-requirements.md) | What the market needs (MR-1 to MR-21), each mapped to the PRD that meets it, with its status |
| [Personas & Jobs-to-be-Done](01-strategy-and-vision/personas-and-jtbd.md) | Who we serve and the jobs they hire us for |

### 2. Planning & Alignment — *what we are building, in what order, and who owns what*
| Doc | Purpose |
|---|---|
| [Roadmap](02-planning-and-alignment/roadmap.md) | Now / Next / Later across four horizons |
| [PRD: Agentic Intake & Treatment](02-planning-and-alignment/prd-agentic-intake-and-treatment.md) | The flagship spec for the core workflow |
| [PRD: Multi-agent Rx & FDA Catalog](02-planning-and-alignment/prd-multi-agent-rx-and-fda-catalog.md) | Ask Rx, code-validated recommendations, dose calculation, prescription records, and the twice-yearly FDA catalog refresh |
| [Feature: Multi-agent clinic](02-planning-and-alignment/feature-multi-agent-clinic.md) | Epic #64: specialist agents with deterministic workflows |
| [PRD: Durable Audit History](02-planning-and-alignment/prd-durable-audit-history.md) | Audit history, attribution and export |
| [OKRs & Success Metrics](02-planning-and-alignment/okrs-and-success-metrics.md) | Objectives, key results, and the metric tree |
| [Stakeholders & RACI](02-planning-and-alignment/stakeholders-and-raci.md) | Decision rights and the operating cadence |

### 3. Execution & Launch — *how we ship it safely and bring it to market*
| Doc | Purpose |
|---|---|
| [GTM & Launch Plan](03-execution-and-launch/gtm-and-launch-plan.md) | Segmentation, pricing, motion, and launch tiers |
| [Release & Rollout Plan](03-execution-and-launch/release-and-rollout-plan.md) | Environments, gating, and the readiness checklist |
| [Risks, Compliance & Mitigations](03-execution-and-launch/risks-compliance-and-mitigations.md) | Clinical safety, data, and the risk register |

## Current state vs. documented plan (honest baseline)

| Capability | In the repo today | In this plan |
|---|---|---|
| Patient & visit records | ✅ Transactional SQLite store (`node:sqlite`): revisions, append-only audit events, no hard deletes, snapshots and restore | Managed SQL adapter (PostgreSQL) for multiple replicas |
| Natural-language intake | ✅ Chat UI + clinic agent on 5 typed tools, every write approval-gated | Same, hardened, plus voice and phone intake |
| Bulk intake | ✅ CSV/JSON upload with a dry-run preview + MCP `bulk_intake` | Migration tooling from incumbent PIMS |
| Programmatic access | ✅ HTTP API with scoped machine credentials + local stdio MCP server | Hosted, authenticated MCP; MCP approval gate (#78) |
| Clinical guardrails | ✅ `brain.md` rules + a 35-case clinical eval suite in CI + a 25-payload injection red-team suite | Rx agent eval gate per clinic (#49) |
| Users / auth / tenancy | ✅ OIDC staff sign-in, roles, one clinic per data volume | Multi-clinic groups |
| Audit history | ✅ History panel, CSV/JSON export, permanent hash-chained agent-to-agent log | Five-year retention (#53) |
| Prescribing support | ✅ Ask Rx API (vet only, off by default): FDA-approved options with code-checked citations and quotes; deterministic dose calculation; FDA prescription record fields | Recommendation card (#45), prescribing-vet approval (#48), controlled-substance handling (#50–#51) |
| FDA drug catalog | ✅ 589 eCFR sections (21 CFR 520–529), refreshed by hand | Automatic refresh on 1/1 and 7/1 from the eCFR, Green Book, labels and withdrawal notices, with staleness warnings and blocking (#95–#103) |
| Deployment | ✅ Docker, CI/CD to ghcr.io, staging/production deploy with smoke tests and rollback | A staging host (`DEPLOY_HOST` not set yet) |
| Scheduling, e-fax, labs | ❌ none | Phased integrations |

## System at a glance

```mermaid
flowchart LR
  staff["Clinic staff<br/>chat · upload"]
  vet["Veterinarian<br/>Ask Rx on a visit"]
  mcp["MCP clients<br/>(stdio)"]
  subgraph app["Express server"]
    clinic["Clinic agent<br/>5 typed tools<br/>reads redacted"]
    route["Ask Rx route<br/>role · switch · rate limit"]
    rx["Rx recommendation agent<br/>read-only + FDA catalog tools"]
    validate["Code validation<br/>citation · species · quotes"]
    dose["Dose calculator<br/>no model"]
    gate["Approval gate<br/>staff Approve / Reject"]
  end
  catalog[("FDA CVM catalog<br/>21 CFR 520–529")]
  subgraph db["Storage authority (SQLite)"]
    records[("Records +<br/>revisions")]
    audit[("Audit events<br/>append-only")]
    a2a[("agent_messages<br/>hash-chained")]
  end
  staff --> clinic
  clinic -- "proposed change" --> gate
  clinic -. "suggests Ask Rx" .-> vet
  vet --> route --> rx
  rx <--> catalog
  rx --> validate --> dose --> vet
  rx -- "every message" --> a2a
  vet -- "chooses a drug" --> gate
  gate -- "approved" --> records
  mcp -- "writes directly (bug #78)" --> records
  records --- audit
  a2a --- audit
```

More diagrams are in the [diagram index](../diagrams/README.md).

## Top open questions (owners to assign)

1. **[OPEN QUESTION]** Is the near-term goal a fundable product, or a portfolio/reference artifact? This plan assumes the former; several decisions below depend on the answer.
2. **[OPEN QUESTION]** Target buyer: independent single-doctor clinics, multi-site groups, or corporate consolidators? Strategy assumes independent + small groups as the wedge.
3. **[OPEN QUESTION]** Build net-new vs. integrate-into-existing PIMS (Practice Information Management System)? Strategy assumes a co-pilot layer first, full system later.
4. **[OPEN QUESTION]** Regulatory posture — is any output ever owner-facing medical guidance, or strictly staff-facing data capture? Current guardrails assume the latter.
