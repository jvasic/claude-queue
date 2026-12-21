# The queue files

All queue state lives in `.claude/queue/` at the root of the main working tree; the task
worktrees live in `.claude/worktrees/`. `/queue-init` creates the first and keeps both out of
git through `.git/info/exclude`, a local file that is never committed, so worktrees never
carry a copy, merges never see it, and no tracked file changes.

| File | Purpose |
| --- | --- |
| `config.json` | Settings. `/queue-options` shows and changes them. |
| `queue.md` | The tasks and their state. Written by the coordinator only. |
| `notes.md` | Short handoff for the next coordinator. |
| `queue.md.bak` | Original queue before the one-time notes migration, if needed. |
| `log.md` | One entry per finished task, written by the coordinator. |
| `merged.md` | Branches already applied by `/queue-merge`. |
| `images/` | Images referenced by tasks (optional). |
| `research/` | Notes, reports and screenshots workers write to outlive their worktree, one folder per slug. |
| `contracts/<name>.md` | Contracts: the specs of large projects, written by a contract writer, run by the coordinator. Format in [contract.md](contract.md). |
| `reviews/<target>.md` | The review swarm rounds on a branch or piece of work: verdicts, kept findings, what was fixed. |
| `foresight/` | Foresight: `state.json` (tonight's start and usage reading), `<night>.md` (the morning note), `ideas.md` (each item and how the user took it). |
| `.usage` | The pane's last usage reading, for the foresight budget. |
| `.last-prompt` | When the user last wrote to the coordinator, for foresight. |
| `context.md` | A master context written with the coordinator, when the user had none elsewhere (`master_context` names it). |
| `tasks/<slug>.json` | The implementation task ID, original branch, and commit each task started from. Checks measure changes from it. |
| `runs/` | Logs of background full-suite runs. |
| `git-hooks/` | The commit guard the task worktrees use. |
| `.running` | The coordinator lock. Never edit. |
| `.runner-session` | The coordinator's session id, for the SessionEnd hook. Never edit. |
| `.limit-pause` | Present while the queue is paused for the usage limit: the window, its percent, when it resets. Written by the pane, and emptied or removed when the limit resets (empty means no pause); `queue.mjs limit status` shows it, `limit clear` lifts it. |
| `.merge.json`, `merges/<round>.json` | Current exclusive integration round and archived results. |
| `owners/`, `bindings/` | Worktree identity records and per-agent grants tied to an acquisition. |
| `.heartbeat-<lease>` | The pane's refresh for a single lease. |

## notes.md

Start with `# Coordinator notes`. Read this file before the tasks. Keep only current state
(including the next unused Q-number), open questions and standing rules. Aim for at most
3,000 characters. Move finished items to `log.md`. Use targeted edits and keep both
Markdown headings in place so that task separators cannot look like opening frontmatter.

After acquiring the coordinator lock, `/queue-start` runs `Q notes migrate --lease <lease>`.
On an old queue it backs up the original as `queue.md.bak`, moves the first `[notes]`
block to `notes.md` and preserves the task bytes. Both parsers still ignore legacy notes.
Conflicting files stop migration. Repeated starts report the character count without
rewriting the files. `/queue-close` runs `Q notes check` before releasing the lock.
Neither command truncates notes.

## queue.md

The coordinator is the only writer while it holds the lock. Workers report back and it
records the result. Edit the file by hand only when no coordinator runs.

- Start with `# Task queue`, a blank line and `---`. Keep that prefix even when empty.
  Separate tasks with a line containing only `---`.
- The first line of a task is its title. Everything below it is the prompt.
- The title carries the task's state as a tag in square brackets. Untagged means waiting.

  | Tag | Meaning |
  | --- | --- |
  | `[running]` | A worker is on it. |
  | `[question]` | Its worker stopped on a question for the user and waits for the answer. |
  | `[paused]` | Set aside by `/queue-close` or the usage-limit pause, its work saved as a `WIP:` commit. Resumed first by the next coordinator, or when the limit resets. |
  | `[done]` | Committed on its branch. |
  | `[blocked]` | Could not be done as written; the reason is under the title. |
  | `[failed]` | Checks could not be made green; the output is summarised in `log.md`. |
  | `[held]` | Kept for later. Never started until the user says so, never cleared. |
  | `[skip]` | Cancelled. Not run; `/queue-clear` removes it. |

- Lines starting with `>` right under the title are the coordinator's notes, not part of the
  prompt:

  | Line | Meaning |
  | --- | --- |
  | `> branch: queue/<slug>` | The task's branch. |
  | `> agent: <id>` | The background agent holding the task. |
  | `> question: <text>` / `> answer: <text>` | A worker's question and its answer. An answer the coordinator gave itself ends with `(coordinator)`. |
  | `> merging: batch/<name>` | Legacy marker. Reconcile against the saved round before retrying. |
  | `> merged: batch/<name> at <commit>` | Applied to that branch as that commit. A task that depends on it builds on the batch. |
  | `> id: Q1`, `> role: worker`, `> slug: name` | Stable task ID, explicit role and slug. Roles are worker, contract, review and scout. |
  | `> workspace: worktree`, `folder` or `none` | Scope of work. Keep user-approved paths in a folder note. Only a coordinator binding grants access. |
  | `> accepted: yes` | The user chose to keep this Foresight build. |
  | `> checks:`, `> open:`, `> wait:`, `> reason:` | Evidence, remaining gaps and reasons for waiting or stopping. |
  | `> worktree:`, `> done:`, `> remains:` | On a `[paused]` task: where its worktree is, what is finished, what is left. |
  | `> contract: <name> [<task id>]` | A contract's task (`T3`), or, with role contract, the writer of that contract. |
  | `> foresight: <night>` | Foresight work nobody asked for yet, started on that night. Its branch stays unmerged until the user keeps it. |
  | `> review: <target>` / `> slug: <slug>` | A review swarm reviewer of that branch or work, and its slug (its review worktree is `.claude/worktrees/review-<slug>`). Removed when it reports. |

- Keep notes contiguous and unique except for question/answer history. Put a literal
  `Prompt:` line between notes and task text. Prefix every pasted line with `| `, including
  horizontal rules. Remove one prefix when assembling the brief. Never paste task text into
  control fields. Legacy unprefixed text remains readable. Old free notes grant no authority.
- `Also: <text>` lines in a prompt are work added later to a running task.
- Images: paste them into the coordinator chat, or drop them in `.claude/queue/images/` and
  name them in the task. Workers read every referenced image before starting.

Example:

```
# Task queue

---
[running] Billing page totals
> id: Q1
> role: worker
> slug: billing-page-totals
> workspace: worktree
> branch: queue/billing-page-totals
> agent: a41c9e
Prompt:
| Show totals per month on the billing page.
---
[question] Export CSV
> id: Q2
> role: worker
> slug: export-csv
> workspace: worktree
> branch: queue/export-csv
> question: All columns or only the visible ones? Recommended: visible ones.
Prompt:
| Add a CSV export to the reports table.
---
Fix the date picker on mobile
> id: Q3
> role: worker
> slug: mobile-date-picker
> workspace: worktree
---
```

## log.md

One entry per finished task, newest last:

```
## 2026-11-23 Billing page totals
- Branch: queue/billing-page-totals. Status: done.
- Summary: one to three lines.
- Files: 4 changed: src/billing/Totals.tsx, ...
- Checks: the RESULT and summary lines the check printed.
- Open: anything left for the user, or none.
```

## merged.md

One line per verified branch. The CLI appends the merge round and immutable task ID after the commit. Source branches are retained.

```
- 2026-11-23: queue/billing-page-totals -> batch/billing. Original: 1a2b3c4. New commit: 5d6e7f8
```

## Slugs

A task's slug comes from its title: lowercase, letters and digits, spaces to dashes, at most
40 characters (`Billing page totals` gives `billing-page-totals`). Its branch is
`<branch_prefix><slug>`, its worktree `.claude/worktrees/queue-<slug>`.

Slugs are never numbered. A new task whose slug another task or branch already has gets a
more specific title instead, and `worktree create` refuses an existing branch unless the
worker resumes the task that owns it (`--resume`, checked against the `> branch:` lines).
