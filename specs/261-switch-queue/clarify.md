# Clarify #261

- The switch takes effect when its write transaction commits. A reserved claim only grants a lease. Admission is the committed `workflow.run_start` event, gated by the current clinic state and claim under the same writer transaction. An admitted run may invoke its scripted model or finish after an off commit.
- The switch counts live waiting rows it moves. A reservation that is rejected at admission is settled by its worker, and a run already started retains its own attempt audit.
- An admitted attempt may finish during a switch. If its outcome would return it to the open queue, the finishing write must follow the switch state at that write. Paused keeps a future retry deadline and off keeps the job out of the open queue.
