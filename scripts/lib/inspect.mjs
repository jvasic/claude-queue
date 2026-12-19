// Both reports are read-only. Never reset, prune or try to repair a checkout here.
import fs from 'node:fs'
import path from 'node:path'
import { runState } from './check.mjs'
import { loadConfig } from './config.mjs'
import { isFresh, ownership } from './lock.mjs'
import { activeMerge, batches } from './merge.mjs'
import { note, readQueue } from './queuefile.mjs'
import { commitAt, exists, git, gitOk, queueDir, QueueError, WORKTREE_DIR } from './repo.mjs'
import { inspectTree } from './worktree.mjs'

const list = dir => exists(dir) ? fs.readdirSync(dir) : []
const branches = root => new Map(gitOk(['for-each-ref','--format=%(refname:strip=2) %(objectname)','refs/heads'], root)
  .split(/\r?\n/).map(line => line.split(' ')))

export function doctor(root) {
  const q = queueDir(root)
  const lines = ['QUEUE ' + q]
  const warn = msg => lines.push('CHECK ' + msg)
  const attempt = (fn, fallback) => {
    try { return fn() } catch (e) { warn(e.message); return fallback }
  }
  const cfg = attempt(() => loadConfig(root))
  const held = attempt(() => ownership(root))
  if (held) {
    lines.push(`Owner ${held.owner || 'CLI'} · ${Math.floor((Date.now()-held.time)/60000)}m since refresh · lease ${held.lease || 'legacy'}`)
    if (cfg && !isFresh(root)) warn('stale lock. Confirm the coordinator stopped before taking over.')
  } else lines.push('No coordinator lock')
  if (exists(path.join(q, '.transition'))) {
    const pid = attempt(() => fs.readFileSync(path.join(q, '.transition'), 'utf8').trim())
    warn('transition in progress, PID ' + pid + '. If this persists, verify the process has ended before moving the stale .transition aside.')
  }
  for (const name of ['log.md', 'merged.md']) if (!exists(path.join(q, name))) warn('missing ' + name)
  for (const p of ['.claude/queue/config.json', '.claude/worktrees/queue-probe/file']) {
    if (git(['check-ignore', '-q', '--', p], root).code !== 0) warn('check local ignore rules for ' + p)
  }
  const tasks = attempt(() => readQueue(root, { requireContent: true }), [])
  const refs = branches(root)
  const known = new Set()
  const ids = new Set()
  const round = attempt(() => activeMerge(root))
  if (round) {
    warn(`merge ${round.id} · ${round.phase} · ${round.target} · inspect ${round.branch} before resuming`)
    for (const e of round.entries) {
      lines.push(e.branch + ' ' + (e.applied || 'pending'))
      if (refs.get(e.branch) !== e.src) warn(e.branch + ' changed during the merge')
    }
  }
  for (const t of tasks) {
    const id = note(t, 'id')
    const b = note(t, 'branch')
    if (!id || ids.has(id)) warn(t.title + ' needs a unique id')
    if (id) ids.add(id)
    if (t.invalid) warn(t.title + ': ' + t.invalid)
    if (t.question) lines.push('QUESTION ' + t.title + ' · ' + t.question)
    if (t.notes.merging && !round) warn(t.title + ' has a stale merging note. Compare the batch and merge records.')
    if (t.tag === 'running' && (!held || !note(t, 'agent'))) warn(t.title + ' needs a live worker check before resuming')
    if (b) {
      if (!refs.has(b) && !t.notes.merged) warn(b + ' missing. Inspect the recorded base and history before resuming.')
      known.add(b)
    }
  }
  for (const b of attempt(() => batches(root), [])) {
    if (b.published) {
      for (const e of b.entries) {
        if (refs.get(e.branch) === e.src) known.add(e.branch)
        if (tasks.some(t => note(t,'id') === e.id && !t.notes.merged)) warn(e.id + ' already verified in ' + b.target + '. Reconcile queue notes.')
      }
      if (!refs.has(b.target)) warn('verified batch branch no longer present: ' + b.target)
    } else if (b.phase === 'abandoned') lines.push('PRESERVED ' + b.branch)
  }
  for (const b of refs.keys()) if (cfg && b.startsWith(cfg.branch_prefix) && !known.has(b)) warn(b + ' has no matching task or verified record. Inspect before reuse.')
  const dir = path.join(root, WORKTREE_DIR)
  for (const name of list(dir).filter(n => /^(queue|review|merge)-/.test(n))) {
    const owner = attempt(() => inspectTree(root, path.join(dir, name)))
    if (owner && (owner.branch ? !known.has(owner.branch) && owner.branch !== round?.branch :
        !tasks.some(t => name === 'review-' + note(t, 'slug')))) warn('unmatched worktree ' + name + '. Preserve and inspect changes.')
  }
  for (const name of list(path.join(q, 'runs')).filter(n => n.endsWith('.json'))) {
    const run = attempt(() => runState(root, name.slice(0,-5)))
    if (run && run.state !== 'PASS') lines.push(run.state + ' ' + name + ' · last output ' + run.progress + ' · ' + run.log)
  }
  if (!lines.some(l => l.startsWith('CHECK '))) lines.push('No queue inconsistencies detected')
  return lines
}

export function preview(root, target) {
  const cfg = loadConfig(root)
  const refs = branches(root)
  const history = batches(root).filter(b => b.published)
  const tasks = readQueue(root)
  const archived = history.flatMap(b => b.entries).find(e => e.id === target)
  const selected = archived?.branch || target || history.find(b => refs.get(b.target) === b.head)?.target ||
    note(tasks.find(t => t.tag === 'done' && t.notes.branch) ?? { notes: {} }, 'branch')
  if (!selected) return ['No completed task or verified batch yet.']
  const branch = refs.has(selected) ? selected : tasks.find(t => note(t, 'id') === selected)?.notes.branch?.[0]
  if (!branch || !refs.has(branch)) throw new QueueError('no matching local branch or completed task: ' + selected)
  const head = archived?.src || refs.get(branch)
  const batch = history.find(b => b.target === branch && b.head === head)
  const base = batch?.base || gitOk(['merge-base', commitAt(root, cfg.base_branch), head], root)
  const lines = [branch + ' ' + head, 'Compared with ' + base]
  if (batch) {
    const run = runState(root, batch.check)
    lines.push('FULL ' + (run.head === head ? run.state : 'STALE') + ' · ' + run.log)
  } else lines.push('UNVERIFIED · no full-suite evidence recorded for this tip')
  const entries = (archived ? [archived] : batch?.entries) || tasks.filter(t => note(t,'branch') === branch).map(t => ({
    id: note(t,'id'), title: t.title, branch, slug: note(t,'slug'), open: note(t,'open'), checks: note(t,'checks')
  }))
  for (const e of entries) {
    lines.push([e.id, e.title, e.applied, e.checks, e.open].filter(Boolean).join(' · '))
    const slug = e.slug || e.branch.slice(cfg.branch_prefix.length)
    if (!/^[a-z0-9-]+$/.test(slug)) continue
    const dir = path.join(queueDir(root), 'research', slug)
    for (const file of list(dir).filter(n => /\.(png|jpe?g|webp|md)$/i.test(n)).slice(0, 8)) lines.push('Artifact ' + path.join(dir, file))
  }
  lines.push(gitOk(['diff','--stat=80,50,12',base,head,'--'],root) || 'No diff')
  lines.push('Try in a new folder: git worktree add --detach <unused-folder> ' + head)
  return lines
}
