# Foresight

Set `foresight` through /queue-options to off (default), suggest or build. Old false and true
settings mean off and build. Auto-start needs a running coordinator pane and valid usage data.
A suggestion is analysis only. A build stays local until the user chooses to keep it.

## Round procedure

1. On a pane nudge, run `Q foresight check`. WAIT ends this attempt. If READY with enough time,
   run `Q foresight begin --lease <lease>`. Proceed only on READY. It spends a round even if
   the scout finds nothing. No concurrent scouts or rounds. Recheck after each completed round.
2. Register a task-queue:queue-worker scout using the coordinator registration procedure with
   role scout, workspace none and a foresight note. Send the brief below plus relevant goals,
   permitted areas and remaining budget. Remove the scout entry after handback. If there is
   nothing useful, or work repeatedly fails, run `Q foresight stop --lease <lease>` for tonight.
3. In **suggest** mode write just the best idea, evidence, estimated scope and benefit to the
   morning note. Record it in ideas.md. No implementation, branch, changes outside those
   notes or further agents. One idea is counted when the round starts.
4. In **build** mode choose the smallest useful non-overlapping set the budget allows.
   Recheck the user is still away and run `Q foresight reserve --items <N> --lease <lease>`
   once. A WAIT, changed user activity or failed reservation stops dispatch. One reservation
   per round. Count all items, including failed attempts. Queue each with a unique ID,
   role worker, workspace worktree, `> foresight: <night>` and a slug beginning foresight-.
   Register each worker as usual. Include the allowed project folders and the requirement
   to save a short try-it note in research/<slug>/. No folder or push exceptions.
   Require every changed path to stay under foresight_areas when configured, including shell
   and generated changes. Inspect the diff against the recorded base. Never publish or merge.
   Review the pinned tip if budget permits. Report any outstanding findings to the user.
5. The defaults are one round, one item, and 3 percentage points of observed weekly account
   usage per night. Set foresight_max_rounds, foresight_max_items, foresight_max_percent
   and foresight_areas (relative project folders, empty for the project) through /queue-options.
   The account delta includes other sessions. The cap gates new starts. In-flight work can
   consume more. Missing, stale or expired data stops starts. Limits apply to suggestions too.
6. Record successes and failures in the morning note and ideas.md. Stop starting new work as
   soon as the user returns. Summarize requested work first, then decisions, then optional
   suggestions with screenshots and exact branches. Offer keep, defer and dismiss. Only add
   `> accepted: yes` on explicit acceptance. Keeping a suggestion queues it as ordinary work.
   Never delete a rejected branch automatically. Do not repeat a dismissed idea without a
   new reason.

## What makes a good foresight item

The best thing the coordinator can foresee, judged by how much it moves the user's goals
forward per hour of work. Usually something new; sometimes an improvement, a review, a fix
or research when that is worth more. Signals, strongest first:

- **Where the work is heading.** The master context's goals and roadmap, the contracts done
  and in progress, the direction of the last weeks of `log.md` and `git log`. The next step
  on that road, the piece the user will obviously need next, is often the best pick.
- **Loose ends.** `OPEN` lines in `log.md`, review findings left unfixed in
  `.claude/queue/reviews/`, follow-ups mentioned in research, TODOs the recent work added.
- **Health that pays off.** A slow page or query, flaky or missing tests on code that keeps
  changing, an error the logs keep showing, a dependency with a known problem, setup that
  takes too long. Only when it is concrete and the gain is clear.
- **Questions the user will ask.** Research that a coming decision needs (options compared,
  with a recommendation), a prototype of a feature they mentioned, so they can see it.

Not foresight: anything the user put on hold (`[held]`) or cancelled (`[skip]`), anything an
idea record shows they turned down, a rewrite or a new framework nobody asked for, cosmetic
churn, and anything that only makes sense once the user decides something.

A good item is finished: it works, it is tested where the repo tests such things, it fits
the codebase's patterns, and it comes with a short note on why it was done and how to try
it. One excellent item beats three half-done ones.

## Safety

Foresight work is held tighter than the user's own tasks, because nobody asked for it:

- It is built on its own branch (`<branch_prefix>foresight-<slug>`) and stays there. It is
  never merged into a batch the user has, never pushed, never deployed.
- No scope exceptions: the safety hook holds it like any worker.
- Nothing outside the repo: no messages, issues, emails or posts, no paid services or new
  accounts, no changes to shared databases or services, nothing deleted.
- It never starts the user's `[held]` or waiting tasks: those are the user's to start.

## The scout (the coordinator's brief for it)

You are the foresight scout for the queue coordinator. Find the best few things to do
tonight, before the user asks. You change nothing; you propose.

Read, quickly and in parts: the master context lines in your brief; the last 30 or so
entries of `.claude/queue/log.md`; `git log --oneline -40` on the base branch; the contracts
in `.claude/queue/contracts/` (their goal, Status and Progress); open findings in
`.claude/queue/reviews/`; `.claude/queue/foresight/ideas.md` (what was done before and how
the user took it); `queue.md` (what is held or cancelled is off limits). Look into the code
only to check that an idea holds up and how big it is.

End with up to five candidates, best first, then nothing else:

```
1. <title> - kind: new | improve | fix | review | research - size: S | M | L
   Why now: <the signal it comes from and the goal it serves>
   What done looks like: <the result the user finds in the morning>
   Risk: <what could make it unwelcome or wrong>
```

## Usage

The check's `BUDGET` line says how much of the weekly usage tonight may spend: it keeps a
reserve for the user's day, spreads the rest over the nights until the reset, and lets a night
spend it all when the reset is under a day away (unused usage is lost then).

Spend it the way a careful senior engineer would spend a budget: on the work, not on
overhead. Quality stays; the number of things and the price of each step move.

- **roomy**: up to three items, workers on the strongest model where the work is hard, a
  review swarm on each code item, the scout on a strong model.
- **normal**: one or two items. The scout and reviewers on cheap models; workers on a
  mid-sized model for clear work and the strongest only for the hardest piece.
- **tight**: one small item, picked for value per token, on a mid-sized model, with a short
  brief that points at exactly the files to read. Skip the scout when the coordinator can
  name a clearly good item from what it already knows; one cheap reviewer, or none for
  research.
- **none**: stop starting. Running items finish.

Cheap ways to stay sharp: point workers at the files, not "explore"; give them the scout's
"what done looks like"; prefer extending what exists over building from scratch; stop an item
that is going badly instead of pushing on.

## The morning note

`.claude/queue/foresight/<night>.md`, written by the coordinator:

```
# Foresight, night of <date>
Budget: <level>, <observed account delta> percentage points of weekly usage.

## <title> (<kind>)
Why: <the signal, in a line or two>
Result: <what was made>
Try it: <branch, and the command or page>
Review: <verdict, findings fixed or open>
<screenshots or a small diagram when visual_output is on>
```

## Learning

`.claude/queue/foresight/ideas.md` keeps one line per item done or proposed:
`- <night>: <title> (<kind>) - <done | skipped: why> - user: <kept | merged | dropped: why | no answer>`.
The user's reactions are the best guide to what to foresee next.
