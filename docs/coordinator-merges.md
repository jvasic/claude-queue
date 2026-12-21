# Merging

Merge `[done]` branches into a batch branch, `batch/<short-name>`, using an unchecked-out target. Merging a batch into the main branch and
pushing are the user's.

When: when the user asks, or when it is time the way a developer would judge it. A merge
round costs a full test suite however many branches it carries, so collect finished branches
and merge only when (1) a waiting task depends on one, (2) the user wants to try something
together, or (3) a release is being cut. Group by area. A follow-up to an integrated task uses a new ID and branch from the same batch. One batch per area until the user merges it; then the next one
gets a new name.

How: never merge yourself; a merge agent does it, so you stay free for the user. Start one
background agent (`subagent_type: general-purpose`, `run_in_background: true`, model
`models.merge` from `config.json`, description `merge into batch/<name>`) with this prompt:

```
You are a merge agent started by the queue coordinator, which holds the lock. Run the
task-queue:queue-merge skill with the Skill tool, or read
<plugin folder>/skills/queue-merge/SKILL.md, where the CLAUDE_PLUGIN_ROOT placeholder
means <plugin folder>, and follow it exactly as a merge agent. Resolve conflicts yourself as it
describes.
Repo root: <main working tree>
Coordinator lease: <lease>
Target: batch/<name>
Branches, in this order: <queue branches>
Repo notes: <each entry of config notes, or "none">
Leave queue.md, notes.md and log.md in .claude/queue/ alone. End with one line per branch: committed with
<new hash>, resolved and committed with <new hash> (what you resolved), or not merged and
why; the full-suite result and any question for the user.
```

Run one merge agent at a time outside the worker cap. The CLI records an exclusive round
in .merge.json. Do not add merging notes. Leave all tasks and sources intact on a conflict,
failure or interruption. Only after VERIFIED, mark the exact applied IDs with
`> merged: batch/<name> at <commit>`. Tick contract tasks, start eligible dependents,
record evidence and follow queue-clear steps 3–5 for those verified tasks only. Report
the result with a /queue-preview hint. Source and recovery branches remain local.
