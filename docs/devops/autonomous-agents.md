# Automatic drafts (MA-15, MA-16, MA-18 to MA-21)

Four agents start work when something happens to a visit. They stop at a draft: **nothing they write is saved or sent until staff approve it.** None of them has tools, and none can prescribe.

| Agent | Starts when | Drafts | Approved by | Decided by code, not the model |
|---|---|---|---|---|
| `triage` | A pet checks in | Urgency and specialty | Any staff | Emergency red flags |
| `bill-draft` | A visit closes | Bill lines | Any staff | Prices, office charge, list of unbilled services |
| `visit-summary` | A visit closes | Owner summary | A veterinarian | Medication list and doses |
| `owner-reminder` | A follow-up is booked | Reminder message, or a recheck date if none was set | Any staff | Date and location |

## Turning them on

1. Set `VET_AUTONOMOUS_AGENTS=true`, `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL`, then restart. Any value other than `true` or `false` stops startup.
2. An admin sets each agent to **On** under **Automatic drafts** in the app (choose a reason, then **Save**), or with `PUT /api/agents/:id {"state": "on", "reason": "evaluation"}`. Events from before that are not run.

**Do not use these with a real clinic yet.** They have no evaluation suite (MA-32, MA-36), a veterinarian has not reviewed the red-flag list (MA-33), and `agent-home/fee-schedule.json` holds example prices.

## Switching them (MA-16, #58)

Each agent has one of three states per clinic. Every change needs a reason (`incident`, `maintenance`, `evaluation`, `clinic_request`, `testing` or `other`) and is audited as `agent.switch` with who made it, the new and previous state, the reason and how many jobs it moved. Only an admin can change a state.

| State | New events | Waiting work | Staff "Draft … again" |
|---|---|---|---|
| **On** | queued and run | runs | allowed |
| **Paused** | kept as *held*, not run | held; runs when switched back on (still skipped once 24 hours old) | hidden; the API answers 409 `agent disabled` |
| **Off** | kept as *skipped* | cancelled in the same transaction as the switch | hidden; the API answers 409 `agent disabled` |

A draft that was already being written when its agent was paused or switched off is **not** cancelled: it finishes and appears in the review queue marked **from a disabled agent**. Approve or reject it as usual. A job claimed but not yet started when the switch changed does not start.

## The kill switch

Set `VET_AGENTS_KILL_SWITCH=true` and restart to stop every non-clinic agent at once, whatever each clinic's settings say: the four draft agents and the Rx recommendation agent (Ask Rx and the chat agent's hand-off to it). The clinic chat agent keeps working. New events are kept as skipped (`kill_switch`), no agent worker starts, and the switches panel shows that the kill switch is on. Admins can still record clinic states; they take effect after the kill switch is turned off. Any value other than `true` or `false` stops startup.

## Turning them off

- One agent: set it to **Off** (or **Paused** to keep its work for later). Drafts already in the review queue stay; reject them there.
- All draft agents: set `VET_AUTONOMOUS_AGENTS=false` and restart.
- Every non-clinic agent, including Rx: the kill switch above.

## What to expect

- Drafts appear in every staff member's review queue as **Automatic**, for up to seven days.
- If a field the draft was based on changes, approving it returns a conflict. Use **Draft … again** on the visit.
- A failed draft is retried after 1 and 5 minutes, then marked failed on the visit.
- An emergency red flag appears in the review queue only. It does not page anyone, so staff must still assess every patient on arrival.
- Work more than 24 hours old, for example after an outage, is skipped.

## Finding out what happened

- `agent.job`, `agent.job_requested` and `agent.switch` audit events, plus the usual workflow run and proposal events. The initiator is `agent-workflow`; the reviewer is the person who approved.
- **Agent conversations** in the History panel shows each request (from `workflow`), answer and check.
- Jobs live in the `agent_jobs` table for 30 days.
