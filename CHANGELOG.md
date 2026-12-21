# Changelog

## 0.6.1

- Fixed recursive Git hooks on worktree resume. Re-running `worktree create --resume`
  repairs the saved hooks path. The guard now reads configuration once per commit and
  installs extra wrappers only for executable repository hooks.
- Moved coordinator notes to `notes.md` and added headings to both files so Claude can
  edit long notes in auto mode. The first `/queue-start` backs up old queues as
  `queue.md.bak` and preserves task bytes. Start and close check the 3,000-character target.

## 0.6.0

- Added two read-only skills. /queue-doctor inspects queue health and recovery needs.
  /queue-preview shows local batches and individual tasks with check evidence and artifacts.
- Workers can use an isolated worktree, an approved existing folder, both, or no checkout.
  A dedicated worker type waits for registration. Folder grants and push permission are
  separate. Legacy free notes no longer disable guards. Ordinary sessions stay unaffected.
- Cleanup verifies ownership and leaves unexpected, locked or unregistered folders alone.
  Pre-upgrade worktrees without ownership records need manual inspection. Legacy migration
  refuses tracked or ambiguous folders. New presets omit environment files.
- Merges squash pinned tips on private integration branches. Only a successful full suite
  on that clean tip permits publication. Keep original and recovery branches. Interrupted
  merges retain their round details. The target must be local and unchecked-out.
- Changed checks distinguish skipped and incomplete runs, handle spaces and support argv
  arrays. Complex dynamic shell templates need conversion to arrays. Empty full suites
  cannot certify a merge. Full-suite reports include the commit, process and last output.
- Coordinator leases protect refresh and release. Pane heartbeats cannot revive an old
  lock. The pane highlights decisions and previews, and checks overlapping usage limits.
- Foresight supports off (default), suggest and build. Old true selects build. New defaults
  limit starts to one round and one item per night and stop at a three-point weekly
  account delta. Missing or stale readings suspend starts. See docs/foresight.md.
- Reviewers use pinned commits and can report inconclusive results. Unanswered questions
  survive close and resume. Branch tasks use stable IDs and explicit roles.

## 0.5.0 - 2026-12-16

- Foresight (experimental, `foresight`, off by default): when the queue is on but quiet, in
  the foresight hours (`foresight_hours`, 22:00-07:00 by default), with you away
  (`foresight_idle_minutes`, 60), no contract running, slots free and the machine idle, the
  coordinator does the next thing you would most likely want before you ask. A scout reads
  your goals, recent work and loose ends and proposes candidates; the best are built on their
  own `foresight-` branches, reviewed, and summed up for you when you are back. Several rounds
  a night when there is time. `queue.mjs foresight check` says whether a round may start and
  how much usage the night may spend: a reserve is kept for your day, the rest of the weekly
  usage is spread over the nights until the reset, and all of it may go when the reset is
  under a day away. When it is tight, foresight does fewer things on cheaper models rather
  than worse ones.
- The pane writes its usage reading to `.claude/queue/.usage` every minute, and the prompt
  hook notes when you last wrote to the coordinator.

## 0.4.0 - 2026-12-16

- Master context (`master_context`): a file or folder about the company the work is for, its
  people, purpose, goals and roadmap. The coordinator reads it at start and keeps it in mind,
  and a worker's brief carries only the lines that bear on its task. With none set, the
  coordinator asks at start, and can write one with you into `.claude/queue/context.md`;
  `none` stops the question.
- Contracts (`/queue-contract`): a writer on a strong model (`models.contract`, opus by
  default) turns a large project into a spec in `.claude/queue/contracts/<name>.md`, with
  acceptance criteria, design, decisions, a task plan for parallel work, and review
  milestones. Once you approve it, the coordinator builds it on its own, merging into the
  contract's batch and reviewing at milestones, and brings you only what the contract leaves
  open.
- Review swarms (`/queue-review`): reviewers on a cheap, fast model (`models.review`, haiku by
  default) fill the free worker slots and check a batch in parallel, each on a part that
  `queue.mjs review split` balances by changed lines, while one of them runs the app and uses
  it. They report real problems, not preferences. The coordinator keeps what holds up, has
  workers fix it, and reviews again, two fix rounds at most. It also reviews research,
  contracts and docs.
- `queue.mjs worktree create --kind review` makes a detached worktree of the reviewed branch;
  the safety hook keeps reviewers to it and contract writers to `.claude/queue/contracts/`.

## 0.3.0 - 2026-12-16

- Visual output (`visual_output`, on by default): the coordinator shows the messages that
  matter most as markdown tables and box-drawing diagrams it draws itself from the workers'
  reports. Choices come side by side, with sketch previews when the options differ in layout
  or structure; finished work as a before/after or a diagram of what changed, sometimes
  several tasks in one picture; status as a table. When a worker already works in a browser,
  the coordinator can ask it for screenshots, which it saves to `.claude/queue/research/<slug>/`
  and lists on a new `IMAGES:` report line, and you get links to them. Set it to `false` for
  plain lines.

## 0.2.2 - 2026-12-16

- 50 more coordinator nicknames, codename style (Meridian, Kairos, Parallax, Helix, Aegis and more).
- The plugin sets an icon for its listing in Anthropic's plugin directory.

## 0.2.1 - 2026-12-12

- Usage-limit pause: when the 5-hour or weekly usage limit reaches `usage_pause_percent`
  (95 by default, 0 for off), the pane blocks new agents and the coordinator has running
  workers save `WIP:` commits; their tasks are tagged `[paused]` and the lock is kept. A
  minute after the window resets the queue resumes by itself. `queue.mjs limit status|clear`
  shows or lifts the pause.
- Finished workers no longer linger in the pane: workers and merge agents stop their background
  commands before reporting, and the pane drops an agent once it has handed back its report.

## 0.2.0 - 2026-11-25

The queue moves and never touches a tracked file.

- Queue state lives in `.claude/queue/` (worktrees stay in `.claude/worktrees/`); both are
  kept out of git through `.git/info/exclude`. `/queue-init` no longer edits `.gitignore` or
  `CLAUDE.md`, and moves a 0.1 `claude-queue/` folder to the new place. The old `.gitignore`
  line and `CLAUDE.md` section are left for you to remove.
- Sessions in a repository with a queue get a short note at start from a SessionStart hook;
  sessions in other repositories get nothing.
- Safety hooks (`safety_hooks`, on by default): queue workers cannot push, stash, stage
  everything, or change git or write files outside their worktree. A task with a `> free:`
  line is exempt; `safety_allow` adds folders. Your own sessions are never held.
- Each task worktree has a commit guard that refuses `.env` files and linked files; only what
  git ignores is linked into a worktree; workers stage files by name.
- Checks: `check_env` and `import_checks` make sure the worktree's code is what gets tested; a
  check with no tests named runs none and says so; the full suite runs only with `--full`, in
  the background with a log, and `check --wait` waits for it; long file lists are split to
  fit the Windows command line, and `{files_file}` passes them as a file; changes are measured
  from the commit each task started from.
- A new task never reuses an existing branch: names differ by title, and `--resume` is only
  for the task that owns the branch. A task that depends on merged work starts from its batch.
- `model_rules` replaces `models.worker` and `models.small_task` (old configs still read).
- `worktree remove` refuses a worktree with uncommitted changes unless `--discard` is given.
- `--tests` takes unittest's dotted names as well as paths. The full-suite log fills while it
  runs.
- The lock is created atomically, refreshed every minute and on each prompt, and the pane
  opens and the session is renamed only after the lock is taken. In other sessions the pane
  runs no timer, and the hooks do not start Node in a repository without a queue.

## 0.1.1 - 2026-11-25

- The queue pane finds `claude-queue/` from the session's project root, not from the shell's
  current folder, so it keeps updating after the coordinator `cd`s into a subfolder. A session
  started in a subfolder of the repository finds it in the nearest parent folder that has one.
- When the queue file cannot be read, the pane marks the list `(stale)` and says why, with the
  path it tried, instead of quietly showing the last list it read.

## 0.1.0 - 2026-11-23

First public release.

- `/queue-start` (or `/queue-coordinator`) makes a session the queue coordinator: it keeps
  `claude-queue/queue.md`, runs up to `max_workers` background workers (4 by default), each on
  its own branch and git worktree, brings their questions to you and merges finished branches
  into batch branches.
- `/qw`, `/queue-merge`, `/queue-clear`, `/queue-close` and `/queue-help`.
- `/queue-init` sets a repository up, shows a short quickstart and starts the coordinator; in a
  repository already set up it changes nothing. `/queue-options` shows and changes the settings.
- `/queue-panel` opens a live pane with workers, questions, next tasks and other sessions.
- Checks, worktree links, worker models, branch prefix and repo rules are configured in
  `claude-queue/config.json`, with examples for Python, Node and mixed repositories.
- One Node script for the lock, worktrees, checks and setup, on Windows, macOS and Linux.
