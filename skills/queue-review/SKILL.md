---
name: queue-review
description: Have the queue coordinator run a review swarm - several cheap, fast reviewers (models.review, haiku by default) checking a batch branch or other queue work in parallel, one of them using the app - then fix what they find and review again. /queue-review <batch branch, or files or folder>. Use when the user types /queue-review.
argument-hint: "<batch/name | branch | path> [what to focus on]"
---

`Q` means `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`, run from the repo root.

Outside the coordinator, check `Q lock status`. If unlocked, tell the user to start
/queue-start and stop. If locked, match the owner from `Q doctor` to the session ID
in ListAgents. A unique abbreviated ID is fine. Ask before forwarding if the match
is ambiguous. Send the whole /queue-review line by SendMessage and confirm in one line.

In the coordinator: the user has decided to run it. Follow "Review swarms" in the queue-start
skill for the target given. Without a target, take the newest batch branch not yet merged into `base_branch`
(`git branch --list "batch/*" --sort=-committerdate --no-merged <base_branch>`) and say which. Text after the target is
a focus to pass to every reviewer.
