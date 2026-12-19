---
name: queue-doctor
description: Inspect queue health and explain interrupted tasks, merges, locks, checks and unmatched worktrees. Read only.
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" doctor` from the main repository.
Group the output into needs attention, active work and preserved history. Compare running agent IDs
with ListAgents when available. Identify the exact task or path and the safest next step.
A missing agent listing is inconclusive. Never edit files, retry a merge, clear a lock, delete
anything or start agents as part of this report. A stale lease can only be recovered after
confirming the owner stopped. An abandoned integration tree may contain manual resolutions.
