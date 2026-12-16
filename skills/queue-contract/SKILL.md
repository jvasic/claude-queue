---
name: queue-contract
description: Have the queue coordinator write a contract - a spec for a large project, written by a strong-model worker (models.contract) - and, once the user approves it, build it with queue workers mostly on their own, with review swarms at milestones. /queue-contract <what to build>. Use when the user types /queue-contract.
argument-hint: "<what to build>"
---

`Q` means `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`, run from the repo root.

If this session is not the coordinator: when `Q lock status` prints `LOCKED`, send the whole
`/queue-contract ...` line to the coordinator with SendMessage (find it with ListAgents; it is
named `Queue Coordinator <nickname>`) and say so in one line. Otherwise tell the user to start
`/queue-start` first, and stop.

In the coordinator: follow "Contracts" in the queue-start skill. With no text after the
command, ask what to build. `/queue-contract` alone while a contract runs shows its progress
instead: tasks by state, the milestone reached, open decisions.
