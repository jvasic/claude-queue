---
name: queue-merge
description: Integrate eligible completed tasks into a local batch after full checks, keeping source branches and failed work recoverable.
argument-hint: "<batch/name> [task branches...]"
---

Run from the main repository. Q means `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"`.
Use one invocation at a time. The coordinator gives its merge agent the lease for this round. If the session environment
is unavailable, also supply the coordinator’s session ID with `--session <id>` on mutations.
Append `--lease <lease>` on mutations under that lock. For a standalone merge, if `Q lock status`
reports LOCKED, send the request to its owner and stop. No other session may borrow a live lease.
Use an unchecked-out local target, normally batch/<area>. The user handles final integration
into their checked-out branch. No push, stash, force deletion, reset or edits in the main tree.
A refused tool call stops the round. Keep every source branch.

1. Read the project's rules and the queue config. Run `Q merge plan --target <target> [branches...]`.
   Report eligible tasks, exclusions, file overlaps, checks and retained sources. Read matching
   log entries. If empty, stop. Only the coordinator can mark a Foresight item accepted after the
   user chooses to keep it. Ask the coordinator to assign missing task IDs. A full suite must be
   configured to publish a batch. If absent, explain the missing evidence before starting.
2. Run `Q merge start --target <target> --expect <PLAN fingerprint> [branches...]` with the same selection. Record ROUND and
   WORKTREE. It reserves the repository's merge slot and creates an isolated integration branch.
   Do not add merging notes or change the task state during the round. The saved round identifies
   the tasks exclusively.
3. Run `Q merge next --run <round>` repeatedly, one invocation per result.
   - APPLIED or RECOVERED records one task and commit. Continue.
   - CONFLICT gives the integration folder and pre-task commit. The script squashes the entire
     pinned source tip, including later commits. Resolve only there, using Edit or Write and
     staging each resolution by name. Preserve both tasks' intent. Inspect the staged diff,
     run `Q check --worktree <folder> --base <pre-task commit> --tests <relevant test>`,
     and verify the result. Then `Q merge continue --run <round>` and return to next.
     If a choice is the user's, checks fail or the manual caller needs help, stop and report
     the exact round, folder and question. Preserve the tree and all source branches.
   - CHECK gives the folder and final tip. Continue to step 4.
4. Run `Q check --worktree <folder> --full` once. Keep the run ID. For RUNNING, repeat
   `Q check --wait <full-run-id>` until a terminal result. Only PASS counts. On failure,
   interruption or missing evidence, leave the round intact. Report the log and the next
   action. Retry the suite after an environment fix. For source changes, preserve this
   attempt and start a new round only after resolving the issue.
5. Run `Q merge finish --run <round> --check <full-run-id>`. Only VERIFIED means the
   batch advanced. The CLI checks the original tips, publishes with a compare-and-swap,
   writes the history and cleans the owned integration worktree. It retains source and
   recovery branches. Report the exact batch tip, task commits, resolutions and check result.
   The coordinator alone updates queue.md and clears verified tasks. Never mark a partial
   result as merged or clear it. Stop your background commands before handing back.

For an interruption use /queue-doctor first. Inspect the saved phase, integration status,
source tips and target. After verifying the previous agent stopped, `Q merge resume --run <round>`
binds the saved round to the current lease. Continue from the recorded phase. For publishing
or verified, retry finish to reconcile. For creating or applying with uncertain contents,
preserve it and ask before `Q merge abandon --run <round>`. This archives the round and
keeps every file and branch. Never replay an uncertain commit automatically.
