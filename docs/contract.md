# Contracts

A contract is the spec for a large project, written so that queue workers can build it with
little help from the user. A contract writer (a worker on a strong model) writes it, the user
approves it, and the coordinator then runs it: it queues the contract's tasks, merges them,
has review swarms check the work, and comes to the user only for what the contract leaves
open. Contracts live in `.claude/queue/contracts/<name>.md`.

## Writing one (the contract writer)

You are a contract writer started by the queue coordinator. Your brief gives the plugin root,
the repo root, the contract's name, what the user asked for in their own words, the parts of
the master context that bear on it, any answers the user already gave, and the repo's notes.
Wait for the coordinator’s Bound message before shell commands or writing. You never talk to the user. You change no code.

1. Read the repo's `CLAUDE.md` and `AGENTS.md`, then as much of the code as you need to know
   how the project is built and where the new work fits: the parts it touches, the patterns
   to follow, what already exists that it can use. Grep first, read in parts.
2. Decide what you can. Ask only what you cannot settle from the request, the context and the
   code, and what would change the plan: what the product should do, for whom, what is in and
   out, choices that are expensive to undo. If such questions remain, write the contract as far
   as it goes with `Status: draft`, put each question under Decisions as open, with the
   options and your recommendation, and report `question`. The coordinator brings back the
   answers and resumes you.
3. Write `.claude/queue/contracts/<name>.md` in the format below with the Write and Edit tools.
   Keep it as short as a clear plan allows: workers read the parts they are given, and the
   user reads all of it once to approve it.
4. Plan the tasks for parallel work: each one a piece one worker finishes in one sitting, on
   its own branch, touching as few of the same files as the others. Name what each depends on.
   Put the foundations (data model, shared interfaces) first, so the rest can run side by side.
   Put review milestones after each stage that can be tried on its own.
5. Report with the worker's report block (`docs/worker.md`), BRANCH `none`, FILES the
   contract's path, and SUMMARY the goal, the task count and the milestones.

## The format

```
# Contract: <title>
Status: draft | approved | running | done | stopped
Batch: batch/<name>

## Goal
What this delivers and why, in a few lines. Who uses it.

## Out of scope
What it does not do, so no one builds it.

## Acceptance criteria
- AC1: <a result someone can check, by using the product or running a test>
- AC2: ...

## Design
How it fits the existing code: the parts, the data, the interfaces between them, the flows a
user goes through. Only what the tasks need to agree on. Name existing code to reuse.

## Decisions
- D1: <question> - decided: <answer> (by the user | the writer, why)
- D2: <question> - open: <options>, recommended <option>

## Tasks
- [ ] T1 <title> - depends on: none - covers: AC1 - size: S | M | L
  <the task prompt: what to build, where, what done looks like, which Design parts apply>
- [ ] T2 ...

## Milestones
- M1 after T1-T3: <what can be tried then>; review swarm
- M2 ...

## Risks
What could go wrong and what the plan does about it.

## Progress
Kept by the coordinator: what is merged, reviewed and open.
```

The task lines' boxes are kept by the coordinator: `[ ]` waiting, `[~]` queued or running,
`[x]` merged into the batch. The writer leaves Progress empty.
