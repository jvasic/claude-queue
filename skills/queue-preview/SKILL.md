---
name: queue-preview
description: Show a completed task or local batch with its pinned commit, summary, checks, screenshots, open issues and how to try it. Read only.
argument-hint: "[task ID or local branch]"
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" preview` from the main repository with
the requested task ID or branch as one literal argument. Omit it for the latest verified batch
or a completed task. Read the matching entries in .claude/queue/log.md and reviews if available.
For a report without a branch, use its log entry and saved research directly.

Show one compact card with the branch and exact tip, changes in user terms, full suite result,
any evidence from individual workers, open gaps, existing screenshots as links and a specific
local way to try it from the project's own instructions. Label stale, skipped, unverified and
inconclusive results clearly. Identify unaccepted Foresight items as suggestions.
Do not start servers, create worktrees, change files, run checks, merge, or start workers.
