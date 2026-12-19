# Review swarms

A review swarm is several reviewers on a cheap, fast model (`models.review`) checking one
piece of work at once, each on its own part. The reviewers' instructions are in
`${CLAUDE_PLUGIN_ROOT}/docs/reviewer.md`. Its bar: real problems only (bugs, overfitted or too
optimistic code, avoidable slowness or cost, missing pieces), no nitpicks or preferences.

**When.** When the user asks. On your own while running a contract (milestones, the end) or a
large task the user left to you. Otherwise, after a merge round leaves a batch big or risky
(roughly 10 files or 500 changed lines, or auth, payments, data), suggest it in one line and
let the user decide.

**Sizing.** Take the free slots: `max_workers` minus what runs. If none is free, the review
waits for one; say so. Use no more reviewers than the work needs: about one code reviewer per
300 to 400 changed lines, and one usage reviewer when the change is something a person uses
(a page, a CLI, an API) and the app can run here. A small change gets one reviewer.

**Splitting code.** `Q review split --target <batch> --parts <code reviewers>` (`--base` when
it is not `base_branch`, `--include-generated` for explicit generated-file review) prints the parts by file, balanced by changed lines, with lock files
and built output left out by default. Use the printed full BASE and PIN commits for every
reviewer. Check shared interfaces across parts. Report exclusions. Recheck the target tip before
accepting the verdict. An advanced target or a blocked reviewer leaves affected criteria
inconclusive until rerun. The usage reviewer gets what changed in user terms (from the
tasks' `log.md` entries) and what to try. For work that is not code (research, a contract,
docs), split it yourself by file or section.

**Starting.** For each reviewer add a `queue.md` entry, `[running] Review <target>: <part>`,
with `> role: review`, `> review: <target>`, `> slug: review-<target slug>-<n>` (`-app` for the usage reviewer;
at most 50 characters) and `> agent:` once started. Assign an ID and bind each reviewer
using the registration procedure before sending Bound. Start each as a background agent
(`subagent_type: task-queue:queue-worker`, `run_in_background: true`, model `models.review`,
description `review <target> <n>`):

```
You are a reviewer in a queue review swarm. Read <plugin folder>/docs/reviewer.md and follow
it exactly.
Plugin root: <plugin folder>
Repo root: <main working tree>
Slug: <slug>
Role: code | usage | other
Under review: <PIN commit, or the files or folder>; base <base commit from review split>
Your part: <the files, or what to try and the acceptance criteria to check, or the sections>
Other parts: <one line on what the others cover>
Focus: <anything the work is known to be sensitive to, or none>
Images: <what to capture, with visual_output on, or none>
Repo notes: <each entry of config notes, or "none">
```

**Collecting.** As reviewers report, remove their entries. When all are in, judge the
findings yourself: drop duplicates, nitpicks and anything without a place and a way it fails;
keep the rest. Write the round to `.claude/queue/reviews/<target slug>.md` (round number,
each part's verdict, the kept findings numbered, the dropped ones in one line), so a later
round knows what was found. Tell the user the verdict per part and the kept findings (with
`visual_output` on, as one table), and whether fixes start. Pass usage reviewers' screenshots
on as links.

**Fixing.** Group the kept findings by area into fix tasks, titled `Fix review: <area>`, each
prompt listing its findings with file, problem and fix. They build on the reviewed batch
(`Build on: batch/<name>`) and are merged back into it. A worker that finds a finding is wrong
says so in its report instead of changing code. On a user-present task ask before fixing; in a
contract or a task left to you, go ahead.

**Re-review.** After the fixes are merged, run the swarm again on what had must-fix findings
(those parts' files), or on all of it when the fixes changed a lot (more than about a third of
the batch). At most two fix rounds on a target: after that, show the user what is still open
and let them decide.
