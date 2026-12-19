---
name: queue-help
description: Print a short help for using the task queue. No tools, no changes. Use when the user types /queue-help or asks how the queue works.
---

Print the text below as it is, then stop. Use no tools and change nothing.

```
THE QUEUE
A coordinator session keeps a list of tasks (.claude/queue/queue.md) and runs background
workers on them, each on its own branch and worktree. You describe work; it gets done and
waits for you.

SET UP     /queue-init once per repo; it also starts the coordinator. /queue-options shows
           and changes the settings.
START      /queue-start (or /queue-coordinator). Auto mode (Shift+Tab) lets workers run
           without stopping for permission prompts.
ADD WORK   Just describe it. Or /qw <task> (start now), /qw N <task> (split between N
           workers), /qw <session>: <task> (send to another open session).
ANSWER     The coordinator brings workers' questions to you; reply in the chat.
STATUS     Ask "status". /queue-panel opens the live pane.
PREVIEW    /queue-preview [branch or task ID] shows results, evidence and how to try them.
DOCTOR     /queue-doctor inspects locks, workers, checks and interrupted merges read-only.
SCOPE      Name another folder for direct work, or request research without a checkout.
HOLD       "Keep it for later" holds a task. "Cancel it" skips it.
CONTRACT   /queue-contract <what to build>: a strong model writes the spec, you approve it,
           workers build it, review swarms check it; you're asked only what it leaves open.
REVIEW     /queue-review [batch]: cheap, fast reviewers check a batch in parallel, one uses
           the app; workers fix what they find and the fixed parts are reviewed again.
CONTEXT    master_context (/queue-options) points at a file or folder about the company:
           people, goals, roadmap. The coordinator asks at start when none is set.
FORESIGHT  /queue-options foresight off, suggest or build. Defaults to off. Suggestions
           are ideas only. Builds stay on separate branches until you accept them.
MERGE      Say "merge everything done" (goes into a batch branch), or /queue-merge <branch>.
CLEAR      /queue-clear (merged and cancelled tasks). /queue-clear all also takes unmerged.
LIMITS     When the 5-hour or weekly usage limit reaches 95% (usage_pause_percent in
           /queue-options; 0 is off), workers save their work and the queue pauses. It
           resumes by itself once the limit resets.
VISUALS    The coordinator shows choices, finished work and status as tables and diagrams,
           with screenshots when a worker took them. visual_output false in /queue-options
           turns it off.
CLOSE      /queue-close before you close the session: workers save their work, tasks are
           marked [paused], and the next /queue-start resumes them.

The full command names carry the plugin's prefix (/task-queue:queue-start); the short
names work when no other command uses them.

RULES      Nothing is pushed unless you say so.
           Workers use isolated branches by default. Explicit folder grants are task-specific.
           Hooks check file tools and common Git operations. Shell writes are not sandboxed.
           The queue lives in .claude/queue/, out of git; no tracked file is changed.
           A refused permission stops the work and comes to you; nothing works around it.
           Close the session with /queue-close, not by just closing it.
```
