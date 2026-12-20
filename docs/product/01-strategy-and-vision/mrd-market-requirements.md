# MRD: Market requirements for VetScribe

**Category:** Strategy & Vision
**Owner:** Jason Baker (PM)
**Last updated:** 2026-12-20
**Related:**
- [Market & competitive landscape](market-and-competitive-landscape.md)
- [Personas & JTBD](personas-and-jtbd.md)
- [Flagship PRD](../02-planning-and-alignment/prd-agentic-intake-and-treatment.md)
- [Rx and FDA catalog PRD](../02-planning-and-alignment/prd-multi-agent-rx-and-fda-catalog.md)

> This document states **what the market needs**, independent of how we build it. The PRDs state how the product meets each need. Market sizes and willingness to pay remain **[ASSUMPTION]** until validated with design partners; see the landscape doc.

---

## 1. Market problem

Independent and small-group companion-animal clinics have two problems:

- **Documentation.** Staff re-type what happened in a visit into forms, late and incompletely. This causes missed charges, thin records and burnout.
- **Prescribing.** Prescribing safely means cross-checking species, labeled dose, interactions, breed sensitivities and approval status across regulations, labels and FDA notices that change throughout the year. Clinics need help with both, and they won't accept AI that makes things up or acts without a person signing off.

## 2. Target segments

| Segment | Priority | Why |
|---|---|---|
| Independent companion-animal clinics (1–3 locations, US) | Beachhead | Feel the labour shortage most; quick to buy; underserved by incumbents' AI |
| Small groups (4–10 locations) | Second wave | Same pain, plus a need for consistent records across sites |
| Urgent care and mobile vets | To validate | Acute documentation and prescribing time pressure |
| Corporate chains, international | Not yet | Long sales cycles; regulatory variation |

## 3. Market requirements

```mermaid
flowchart LR
  subgraph needs["Market needs"]
    n1["Capture without forms<br/>MR-1 · MR-2 · MR-3"]
    n2["Trust & compliance<br/>MR-4 … MR-11"]
    n3["Prescribing support<br/>MR-12 … MR-18"]
    n4["Adoption & ops<br/>MR-19 … MR-21"]
  end
  subgraph product["Product"]
    p1["Flagship PRD<br/>intake & treatment"]
    p2["Audit history PRD"]
    p3["Rx & FDA catalog PRD"]
    p4["DevOps: Docker, CI/CD, MCP, API"]
  end
  n1 --> p1
  n2 --> p1
  n2 --> p2
  n3 --> p3
  n4 --> p4
```

Priority: **M** = must have to sell to the beachhead, **S** = should have, **C** = could have. "Status" is the product's state on `main` as of 2026-12-20.

### 3.1 Capture and records

| ID | Requirement | Priority | Met by | Status |
|---|---|---|---|---|
| MR-1 | Capture a visit in natural language into a complete, structured record | M | Flagship PRD §4 | Built |
| MR-2 | Itemized, accurate billing with no missed line items | M | Flagship PRD §4.4 (office charge, whole-cent totals) | Built |
| MR-3 | Bulk import of existing patients | M | CSV/JSON upload, MCP bulk intake | Built (preview gap #88) |
| MR-4 | Records are never lost or silently changed: history, restore, no hard deletes | M | SQLite authority, revisions, snapshots | Built (retention gap #80) |

### 3.2 Trust, safety and compliance

| ID | Requirement | Priority | Met by | Status |
|---|---|---|---|---|
| MR-5 | AI never acts without staff approval | M | Approval gate | Built for web chat and upload; **MCP gap #78** |
| MR-6 | Who did what is attributable: initiator, agent, approver | M | Audit history, OIDC staff sign-in | Built |
| MR-7 | Clinic data is isolated per clinic and private | M | Clinic-scoped storage, OIDC, redacted model views | Built |
| MR-8 | Resistant to prompt injection from records and uploads | M | Injection controls and the red-team suite | Built (Ask Rx screening #79) |
| MR-9 | Prescription records meet FDA record-keeping needs (prescribing vet, owner, date and time, location) | M | Rx PRD FR-17 | Built |
| MR-10 | Controlled substances and extra-label use are handled correctly, or blocked | S | #50, #51, #52 | Planned |
| MR-11 | Records retained for the legally required period **[ASSUMPTION: 5 years; varies by state]** | M | #53 | Planned |

### 3.3 Prescribing decision support

| ID | Requirement | Priority | Met by | Status |
|---|---|---|---|---|
| MR-12 | FDA-approved options for the species and condition, with the labeled dose and citation | M | Rx PRD §4.2 | Built (API); card #45 planned |
| MR-13 | No invented drugs, doses or citations: every claim is checked against the source | M | Rx PRD FR-9 | Built (gaps #71, #83) |
| MR-14 | Weight-based dose maths that can be shown and reproduced | S | Rx PRD §4.3 | Built (not yet shown in the UI) |
| MR-15 | The vet makes the decision; the prescribing vet approves | M | Rx PRD FR-20 | Planned (#48) |
| MR-16 | **The drug reference stays current with FDA CVM**: approvals, labels and withdrawals are refreshed at least twice a year, and the app says when the data is out of date | M | Rx PRD §4.5 (feature #95) | Planned (#96–#103) |
| MR-17 | Vets are told when a drug their patient is on is withdrawn or relabelled | S | Rx PRD FR-32 (#103) | Planned |
| MR-18 | Full label safety content (warnings, contraindications, adverse reactions) for every species | S | Rx PRD FR-27 (#98) | Planned |

### 3.4 Adoption and operations

| ID | Requirement | Priority | Met by | Status |
|---|---|---|---|---|
| MR-19 | Works with tools clinics already use (MCP, REST, CSV) | S | MCP server, HTTP API | Built (local MCP) |
| MR-20 | Simple deployment, with safe updates and rollback | S | Docker, CI/CD, staging smoke tests, automatic rollback | Built; no staging host yet |
| MR-21 | Measurable return on investment: minutes saved, charges recovered | M | Admin reporting (roadmap NEXT) | Planned |

## 4. Competitive requirements

| Alternative | What buyers get today | What we must match or beat |
|---|---|---|
| Incumbent PIMS | Breadth, with form-first entry | Capture without forms (MR-1), with billing just as accurate (MR-2) |
| AI vet scribes | Dictation into notes | A structured, billable, auditable record, not just a note (MR-1, MR-4, MR-6) |
| Drug reference subscriptions (formularies and handbooks) | Curated drug monographs, looked up separately | Answers in the visit context, tied to this patient's species and weight, from current FDA data, with citations (MR-12, MR-14, MR-16) |
| Status quo | Typing into forms; prescribing from memory | Time saved, with safety the clinic can see (MR-5, MR-13) |

## 5. Constraints

- **Regulatory.** This is staff-facing decision support, never advice owners see. The product supports labeled use only until #52. **[NOT LEGAL ADVICE]** State veterinary records law and DEA rules need review for each launch state.
- **Data handling.** Patient and owner data stays on the clinic server. Only the GitHub refresh workflow contacts FDA sites. LLM providers are subprocessors.
- **Clinical risk appetite.** Unverified AI output is unacceptable to buyers. The 2026-12-20 decision to auto-merge catalog refreshes without review must be explained to design partners and may need revisiting (Risk R16).

## 6. Market validation plan

- Interview 5–8 independent clinic owners and vets on MR-12 to MR-18: which drug reference they use, how often they check labels, and what they would pay for in-visit decision support.
- Pilot Ask Rx at one design partner, behind its evaluation gate (#49), and measure the metrics in OKR Objective 4.

## 7. Open questions

- **[OPEN QUESTION]** Will vets pay extra for prescribing support, or should it be part of the base plan?
- **[OPEN QUESTION]** Do buyers require a named veterinary reviewer for catalog changes, contradicting the auto-merge decision?
- **[OPEN QUESTION]** Which states do we launch in, given their prescription-record and retention rules?
