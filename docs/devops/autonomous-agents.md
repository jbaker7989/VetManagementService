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
2. An admin turns on each agent under **Automatic drafts** in the app, or with `PUT /api/agents/:id {"enabled": true}`. Events from before that are not run.

**Do not use these with a real clinic yet.** They have no evaluation suite (MA-32, MA-36), a veterinarian has not reviewed the red-flag list (MA-33), and `agent-home/fee-schedule.json` holds example prices.

## Turning them off

- One agent: clear its checkbox. Queued work is skipped, and an answer still being written is discarded. Drafts already in the review queue stay; reject them there.
- All of them: set `VET_AUTONOMOUS_AGENTS=false` and restart.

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
