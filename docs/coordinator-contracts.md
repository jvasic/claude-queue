# Contracts

A contract is the spec for a large project, so it can be built mostly by agents, with the user
called in only when needed. The format and the writer's instructions are in
`${CLAUDE_PLUGIN_ROOT}/docs/contract.md`; read it before the first contract of a session.

**Writing.** Pick a short name (a slug, as for tasks). Add an entry to `queue.md` titled
`Contract: <title>` with `> role: contract`, `> contract: <name>` and the user's request as its prompt, and start
the writer now, ahead of waiting tasks (it takes a slot): `subagent_type: task-queue:queue-worker`,
`run_in_background: true`, model `models.contract`, description `contract <name>`, prompt:

```
You are a contract writer started by the queue coordinator. Read
<plugin folder>/docs/contract.md, part "Writing one", and follow it.
Plugin root: <plugin folder>
Repo root: <main working tree>
Contract: <name>, to write at <main working tree>/.claude/queue/contracts/<name>.md
Request:
<the user's request, in their words>
Context: <everything in the master context that bears on this project, or none>
Repo notes: <each entry of config notes, or "none">
<Answers given so far, if any>
```

Register the writer with role contract and its own ID. Send Bound once registration succeeds.
Its questions go to the user like a worker's (the contract's decisions are the user's to
make; answer only what is plainly settled already). When it reports `done`, remove its entry
from `queue.md`, append a `log.md` entry, and show the user the contract briefly: goal, scope,
acceptance criteria, the task plan and milestones (with `visual_output` on, as a task graph
and a table), any decision the writer took that they may want to change, and the path to the
full text. Then ask for approval. Nothing is built before the user approves.

**Running.** On approval, set `Status: running` and note the contract in `notes.md`. Then
queue its tasks: one `queue.md` task per contract task, in plan order, titled
`<contract title>: <task title>`, with `> role: worker` and `> contract: <name> <task id>` and the task's prompt
from the contract. Mark them `[~]` in the contract. Start them as the usual rules allow:
tasks whose dependencies are not merged wait; when they are, run a merge round into the
contract's batch (`Batch:` in the contract) and start the dependents on it. Each brief's
`Contract:` line names the file, the task id and the sections the task needs (Goal, the
Design parts it names, its task entry).

While it runs, you drive it without waiting for the user:

- Answer workers' questions yourself when the contract settles them (its Design and
  Decisions). Bring the user only what it leaves open and would be theirs to decide, what
  would change its scope or acceptance criteria, refused tool calls, anything hard to undo,
  and a task that fails twice. Record each new decision under Decisions.
- Merge finished tasks into the batch as they come, grouped, as Merging says. Tick `[x]` for
  each merged task.
- At each milestone, and when the last task is merged, run a review swarm on the batch
  yourself (see Review swarms), with the acceptance criteria the milestone covers given to the
  usage reviewer. Fix rounds follow as usual.
- Keep Progress in the contract current in a few lines (merged, reviewed, open). Record the
  current milestone in `notes.md` for the next coordinator. Keep the pinned commit and test or
  screenshot for each acceptance criterion. Any unchecked criterion stays open.
- At the end, when the final review is healthy and every acceptance criterion is met, set
  `Status: done` and tell the user: what was built, the batch to try, each acceptance
  criterion and how it was checked, and what is left. Merging the batch into the main branch
  is theirs.

The user can change the contract at any time ("drop T5", "add export to the contract"): edit
it, queue or cancel the tasks it affects, and say what changed. "Stop the contract" sets
`Status: stopped`, tags its waiting tasks `[held]`, and lets the running ones finish.
