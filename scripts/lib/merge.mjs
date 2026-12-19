// Build on a private branch. Only a verified, unchanged result may advance
// the target, using Git's expected-old-value check. Source refs are retained.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from './config.mjs'
import { assertOwner, serialized } from './lock.mjs'
import { note, readQueue } from './queuefile.mjs'
import { canonical, commitAt, exists, git, gitOk, queueDir, QueueError, readJson, saveJson } from './repo.mjs'
import { addTree, inspectTree, installGuard, linkInto, readRecord, remove, worktreePath } from './worktree.mjs'
import { runState } from './check.mjs'

const active = root => path.join(queueDir(root), '.merge.json')
const history = root => path.join(queueDir(root), 'merges')
const ref = name => 'refs/heads/' + name
export const activeMerge = root => readJson(active(root))

export function batches(root) {
  if (!exists(history(root))) return []
  return fs.readdirSync(history(root)).filter(f => f.endsWith('.json'))
    .map(f => readJson(path.join(history(root), f))).sort((a, b) => b.started.localeCompare(a.started))
}

function tip(root, branch) {
  gitOk(['check-ref-format', '--branch', branch], root)
  const result = git(['show-ref', '--verify', '--quiet', ref(branch)], root)
  if (result.code === 1) return null
  if (result.code) throw new QueueError('cannot read branch ' + branch)
  return commitAt(root, ref(branch))
}

function eligible(t) {
  if (t.invalid) return t.invalid
  if (t.tag !== 'done' || t.question) return t.question ? 'unanswered' : t.tag || 'waiting'
  if (t.notes.merged || t.notes.merging) return 'already merged or merging'
  if (t.notes.review || ['review','scout','contract'].includes(note(t, 'role'))) return 'no implementation'
  if (t.notes.foresight && note(t, 'accepted') !== 'yes') return 'unaccepted Foresight'
  if (!note(t, 'branch')) return 'no branch'
  if (!note(t, 'id')) return 'assign a stable task id first'
}

export function plan(root, target, names = []) {
  const cfg = loadConfig(root)
  if (!target || target.startsWith(cfg.branch_prefix) || target.startsWith('queue-integration/')) {
    throw new QueueError('provide a separate local target branch')
  }
  const old = tip(root, target)
  const base = old || commitAt(root, cfg.base_branch)
  const tasks = readQueue(root)
  const previous = batches(root).filter(b => b.published)
  const lines = ['TARGET ' + target + ' at ' + base]
  const entries = []
  const files = new Map()
  for (const task of tasks) {
    const branch = note(task, 'branch')
    const id = note(task, 'id')
    let why = eligible(task)
    const slug = note(task, 'slug')
    const record = /^[a-z0-9-]+$/.test(slug || '') ? readRecord(root, slug) : null
    const recorded = record && record.id === id && record.branch === branch
    if (!why && (branch === target || (!recorded && !branch.startsWith(cfg.branch_prefix)))) why = 'outside task prefix'
    if (!why && record?.id && !recorded) why = 'mismatched ownership'
    if (!why && tasks.filter(t => note(t, 'id') === id || note(t, 'branch') === branch).length !== 1) why = 'ambiguous task or branch'
    const src = !why && tip(root, branch)
    if (!why && !src) why = 'missing branch'
    if (!why && previous.some(b => b.entries.some(e => e.id === id || e.src === src))) why = 'already applied'
    if (!why && names.length && !names.includes(branch)) why = 'not selected'
    if (!why && git(['merge-base', '--is-ancestor', src, base], root).code === 0) why = 'no new commits'
    if (why) {
      lines.push('SKIP ' + (branch || task.title) + ' (' + why + ')')
      continue
    }
    lines.push('INCLUDE ' + id + ' ' + branch + ' ' + src)
    entries.push({ id, branch, src, slug, title: task.title, checks: note(task, 'checks'), open: note(task, 'open') })
    const paths = gitOk(['diff', '--name-only', '-z', base + '...' + src, '--'], root).split('\0').filter(Boolean)
    for (const p of paths) {
      if (files.has(p)) lines.push('OVERLAP ' + p + ' in ' + files.get(p) + ' and ' + branch)
      files.set(p, branch)
    }
  }
  if (names.some(b => !entries.some(e => e.branch === b))) throw new QueueError(lines.join('\n') + '\nIneligible or missing selection')
  if (names.length) entries.sort((a,b) => names.indexOf(a.branch) - names.indexOf(b.branch))
  lines.push('CHECKS ' + (cfg.checks.full.map(c => c.name).join(', ') || 'none configured, publication requires evidence'))
  const fingerprint = createHash('sha256').update(JSON.stringify({ target, old, base, entries })).digest('hex')
  lines.push('PLAN ' + fingerprint)
  return { lines, target, old, base, entries, fingerprint }
}

function ensurePins(root, round) {
  if (tip(root, round.target) !== round.old) throw new QueueError('target moved, preserve this round')
  const tasks = readQueue(root)
  for (const e of round.entries) {
    const matches = tasks.filter(t => note(t, 'id') === e.id && note(t, 'branch') === e.branch)
    if (matches.length !== 1 || eligible(matches[0]) || tip(root, e.branch) !== e.src) {
      throw new QueueError('task or source changed: ' + e.branch)
    }
  }
}

function checkTarget(root, target) {
  if (gitOk(['worktree','list','--porcelain','-z'], root).split('\0').includes('branch ' + ref(target))) {
    throw new QueueError('target is checked out. Use another batch and leave final integration to the user.')
  }
}

function archive(root, round) {
  saveJson(path.join(history(root), round.id + '.json'), round)
  fs.unlinkSync(active(root))
}

function closeRound(root, round) {
  const wt = worktreePath(root, round.id, 'merge')
  const lines = ['VERIFIED ' + round.target + ' ' + round.head]
  const file = path.join(queueDir(root), 'merged.md')
  for (const e of round.entries) {
    if (!exists(file) || !fs.readFileSync(file, 'utf8').includes('Round ' + round.id + ' task ' + e.id + '.')) {
      fs.appendFileSync(file, `- ${round.started.slice(0,10)}: ${e.branch} -> ${round.target}. Original: ${e.src}. New commit: ${e.applied}. Round ${round.id} task ${e.id}.\n`)
    }
    lines.push('APPLIED ' + e.branch + ' ' + e.applied + ' (source retained)')
  }
  if (exists(wt)) {
    const result = remove(root, round.id, 'merge')
    if (result.code) throw new QueueError(result.lines.join('\n'))
  }
  round.cleaned = true
  archive(root, round)
  return lines
}

export function merge(root, [action, ...names], opts) {
  if (action === 'plan') return plan(root, opts.target, names).lines
  return serialized(root, () => {
    const owner = assertOwner(root, opts, false)
    const cfg = loadConfig(root)
    let round = activeMerge(root)
    const save = () => saveJson(active(root), round)
    if (action === 'start') {
      if (round) throw new QueueError('merge in progress: ' + round.id)
      const { entries, target, old, base, fingerprint } = plan(root, opts.target, names)
      if (opts.expect && fingerprint !== opts.expect) throw new QueueError('selection or tip moved, review the plan again')
      if (!entries.length) throw new QueueError('nothing eligible')
      checkTarget(root, target)
      const id = randomUUID()
      const branch = 'queue-integration/' + id
      const wt = worktreePath(root, id, 'merge')
      round = { id, target, old, base, entries, branch, head: base, started: new Date().toISOString(),
        lease: owner?.lease, phase: 'creating' }
      save()
      addTree(root, wt, ['-b', branch, wt, base], { branch })
      const { linked } = linkInto(root, wt, cfg.worktree_links)
      installGuard(root, wt, linked)
      round.phase = 'ready'
      save()
      return ['ROUND ' + id, 'WORKTREE ' + wt, 'BASE ' + base]
    }
    if (!round || opts.run !== round.id || names.length) throw new QueueError('supply the active --run ID')
    if (action === 'resume') {
      if (round.lease && !owner) throw new QueueError('acquire the coordinator lock first')
      round.lease = owner?.lease
      save()
      return ['RESUMED ' + round.id + ' ' + round.phase]
    }
    if (round.lease !== owner?.lease) throw new QueueError('review the interrupted merge with /queue-doctor before resuming')
    const wt = worktreePath(root, round.id, 'merge')
    if (round.published || (round.phase === 'publishing' && tip(root, round.target) === round.head)) {
      if (action !== 'finish') throw new QueueError('already published, use finish to reconcile')
      round.published = true
      save()
      return closeRound(root, round)
    }
    if (action === 'abandon') {
      round.phase = 'abandoned'
      archive(root, round)
      return ['Preserved all branches and files at ' + wt]
    }
    inspectTree(root, wt, { branch: round.branch })
    ensurePins(root, round)
    const head = commitAt(wt, 'HEAD')
    const entry = round.entries.find(e => !e.applied)
    if (head !== round.head) {
      // Recover the narrow crash window after Git committed but before save().
      if (!entry || !round.tree || gitOk(['show','-s','--format=%P %T',head], wt) !== round.head + ' ' + round.tree) {
        throw new QueueError('integration tip changed unexpectedly. Inspect before continuing.')
      }
      entry.applied = round.head = head
      delete round.tree
      round.phase = 'ready'
      save()
      return ['RECOVERED ' + entry.branch + ' ' + head]
    }
    if (action === 'finish') {
      if (entry || !opts.check) throw new QueueError('finish requires all tasks applied and --check <full-run-id>')
      const run = runState(root, opts.check)
      if (run.state !== 'PASS' || !run.clean || run.worktree !== canonical(wt) || run.head !== head ||
          gitOk(['status','--porcelain','--untracked-files=all'], wt)) {
        throw new QueueError('need passing full checks on the clean integration tip. Round retained.')
      }
      checkTarget(root, round.target)
      ensurePins(root, round)
      round.check = opts.check
      round.phase = 'publishing'
      save()
      gitOk(['update-ref', ref(round.target), head, round.old || '0'.repeat(head.length)], root)
      round.published = true
      round.phase = 'verified'
      save()
      return closeRound(root, round)
    }
    if (!entry) return ['CHECK ' + wt + ' ' + head]
    if (action === 'next' && round.phase === 'ready') {
      if (gitOk(['status','--porcelain'], wt)) throw new QueueError('integration tree has uncommitted changes')
      round.phase = 'applying'
      save()
      const result = git(['merge','--squash','--no-commit',entry.src], wt)
      if (result.code) {
        if (!gitOk(['ls-files','-u'], wt)) throw new QueueError('squash failed: ' + result.err)
        round.phase = 'conflict'
        save()
        return ['CONFLICT ' + entry.branch + ' in ' + wt + ' base ' + head]
      }
      round.phase = 'staged'
      save()
    } else if (action !== 'continue' || !['staged','conflict'].includes(round.phase)) {
      throw new QueueError('unexpected merge step for ' + round.phase + '. Inspect the saved round.')
    }
    if (gitOk(['ls-files','-u'], wt) || git(['diff','--quiet'], wt).code !== 0 ||
        git(['diff','--cached','--quiet'], wt).code !== 1) throw new QueueError('stage all resolutions and verify the nonempty diff first')
    ensurePins(root, round)
    round.tree = gitOk(['write-tree'], wt)
    save()
    gitOk(['commit','-m',entry.title,'-m','From ' + entry.branch + ': ' + entry.src], wt)
    entry.applied = round.head = commitAt(wt, 'HEAD')
    delete round.tree
    round.phase = 'ready'
    save()
    return ['APPLIED ' + entry.branch + ' ' + round.head]
  })
}
