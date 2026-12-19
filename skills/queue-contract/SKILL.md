---
name: queue-contract
description: Have the queue coordinator write a contract - a spec for a large project, written by a strong-model worker (models.contract) - and, once the user approves it, build it with queue workers mostly on their own, with review swarms at milestones. /queue-contract <what to build>. Use when the user types /queue-contract.
argument-hint: "<what to build>"
---

`Q` means `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`, run from the repo root.

Outside the coordinator, check `Q lock status`. If unlocked, tell the user to start
/queue-start and stop. If locked, match the owner from `Q doctor` to the session ID
in ListAgents. A unique abbreviated ID is fine. Ask before forwarding if the match
is ambiguous. Send the whole /queue-contract line by SendMessage and confirm in one line.

In the coordinator: follow "Contracts" in the queue-start skill. With no text after the
command, ask what to build. `/queue-contract` alone while a contract runs shows its progress
instead: tasks by state, the milestone reached, open decisions.
