# MA-15, MA-16, MA-18 to MA-21: agents that start work on their own and stop at a draft

## Decision

The product owner chose **draft only** on 2026-12-25: agents start and finish work without being asked, and staff approve anything that is saved or sent. Prescribing stays with the veterinarian through Ask Rx.

## Acceptance criteria

- AC1 (MA-15): a visit check-in, a visit closing or a follow-up being booked queues a job in the same transaction as the change; a failed change queues nothing.
- AC2 (MA-15): one worker at a time holds a job. A crashed worker's job is taken over after its lease, and a repeat replaces the earlier draft.
- AC3 (MA-15): failures retry after 1 and 5 minutes and stop after three attempts; staff can run a draft again.
- AC4 (MA-15): a draft waits up to seven days and goes stale only when a field it was written from changes.
- AC5 (MA-16): every agent is off until an admin turns it on; the change is audited; turning it off discards queued and in-progress work.
- AC6 (MA-18): the model matches services to fee codes. Code sets prices, and lists every service that was not billed.
- AC7 (MA-19): code writes the medication list and refuses doses, drugs or numbers that are not in the record; a veterinarian approves.
- AC8 (MA-20): code fills in the date and place; a missing date produces a suggested recheck date; nothing is sent.
- AC9 (MA-21): red flags mark an emergency in code with no model call; otherwise the model must quote the complaint and choose from the roster.
- AC10: agents have no tools, see the minimum data, and log every message.

## Out of scope

Evaluation gate and suites (MA-32, MA-36), sending (MA-34), time-based triggers, and agents calling agents (MA-14).
