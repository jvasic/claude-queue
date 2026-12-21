---
name: queue-close
description: Close the queue coordinator safely. Stops starting workers, has each running worker commit its work as a WIP commit and report what is done and what remains, records unfinished tasks as [paused] in .claude/queue/queue.md, updates the notes and log, and releases the lock. Use when the user types /queue-close.
---

Used in the coordinator session, before the user closes it. `Q` means
`node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`, run from the repo root.

If this session is not the coordinator, or `Q lock status` prints `UNLOCKED`, say so in one
line and do nothing else. Verify ownership with `Q lock refresh --lease <lease>` before editing. If another session holds the lock, tell the user to run
`/queue-close` there.

1. **Stop starting workers.** From now on, start no worker, answer no worker's question with a
   resume, and start no merge agent. A merge agent already running is left to finish; wait for
   its report and record it as usual.
2. **Running workers.** For each task tagged `[running]`, send its worker a message
   (SendMessage to its `> agent:` id): in folder or none mode, report progress and stop without committing or cleaning up.
   For a worktree, commit what you have as a work-in-progress commit on
   your branch, with a message starting `WIP:`; keep the worktree; end your report with what
   is done and what remains; then stop. Wait for each to answer. Do not poll: workers report
   back. A worker that cannot be reached is recorded as unreachable.
   Reviewers (a `> review:` line) are told to stop and their entries removed: note in
   `notes.md` which review to run again. A contract writer is told to save the contract as far
   as it goes and stop; its entry goes back to waiting, without its `> agent:` line.
3. **Record each unfinished task** in `queue.md`. Tag it `[paused]` and add these lines under
   the title, from the worker's answer:
   - `> branch: <branch>` (worktree tasks only)
   - `> worktree: <path>` (only if it still exists; with forward slashes)
   - `> done: <what is finished>`
   - `> remains: <what is left>`

   Drop its `> agent:` line. For an unreachable worker, look at the branch and its worktree
   when applicable (`git -C <worktree> log --oneline <base>..`, `git -C <worktree> status --short`) and write
   `> done:` and `> remains:` from that, saying it was unreachable. A `[question]` task keeps
   its question and answer lines and stays `[question]`, so the next coordinator asks
   again. A task that finished while you waited is handled as usual (`[done]`, log entry).
4. **Notes and log.** Keep the heading in `.claude/queue/notes.md` and record only current
   state (including the next unused Q-number), open questions and standing rules. Move
   finished items to `log.md` unless already logged. Append a dated "closed" entry there
   with one line per paused task and its branch when applicable. Run `Q notes check` before
   release. Aim for at most 3,000 characters. If over, condense and check again, preserving
   unresolved issues and rules.
5. **Release the lock:** `Q lock release --lease <lease>`.
6. **Tell the user** it is safe to close, in one line: how many tasks are paused and that
   `/queue-start` resumes them.

Release the lock only with `Q lock release --lease <lease>`, so the pane stops with it. Edit `queue.md`, `notes.md` and
`log.md` with the Edit tool only, never from the shell (`sed`, heredocs,
`cat >>`): text with backslashes, such as a Windows path, comes out mangled. Never push, never
`git stash`, never remove a worktree or branch of a paused task.
