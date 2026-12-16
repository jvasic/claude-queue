---
name: queue-review
description: Have the queue coordinator run a review swarm - several cheap, fast reviewers (models.review, haiku by default) checking a batch branch or other queue work in parallel, one of them using the app - then fix what they find and review again. /queue-review <batch branch, or files or folder>. Use when the user types /queue-review.
argument-hint: "<batch/name | branch | path> [what to focus on]"
---

`Q` means `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`, run from the repo root.

If this session is not the coordinator: when `Q lock status` prints `LOCKED`, send the whole
`/queue-review ...` line to the coordinator with SendMessage (find it with ListAgents; it is
named `Queue Coordinator <nickname>`) and say so in one line. Otherwise tell the user to start
`/queue-start` first, and stop.

In the coordinator: the user has decided to run it. Follow "Review swarms" in the queue-start
skill for the target given. Without a target, take the newest batch branch not yet merged into `base_branch`
(`git branch --list "batch/*" --sort=-committerdate --no-merged <base_branch>`) and say which. Text after the target is
a focus to pass to every reviewer.
