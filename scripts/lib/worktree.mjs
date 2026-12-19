// Task and merge worktrees under .claude/worktrees/.
//   task:  .claude/worktrees/queue-<slug>, on branch <branch_prefix><slug>
//   merge: temporary integration tree, created by merge.mjs
//   review: .claude/worktrees/review-<slug>, detached at the reviewed branch, for a review
//     swarm's usage reviewer to run the app; nothing is committed there
//
// create refuses a branch that already exists unless --resume says the task owns it (its
// "> branch:" line in queue.md names it), records the commit the task starts from in
// .claude/queue/tasks/<slug>.json (check diffs against it), links each worktree_links entry
// that git ignores (a folder as a junction on Windows or a symlink elsewhere, a file as a
// copy), and installs the commit guard. remove unlinks those links first, refuses to delete
// anything while any link is left inside the worktree, and so never deletes through a link
// into the main tree. The branch is always kept.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { loadConfig } from './config.mjs'
import { readQueue } from './queuefile.mjs'
import { QueueError, WORKTREE_DIR, assertLocal, canonical, commitAt, currentBranch, exists, git, gitOk, readJson, saveJson, isIgnored, queueDir, toPosix } from './repo.mjs'

const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/

export function checkSlug(slug) {
  // The slug names a folder that remove deletes: lowercase letters, digits and dashes only, so
  // it can never be empty, "..", a path or absolute.
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new QueueError(`bad slug: '${slug}'`)
}

export function worktreePath(root, slug, kind = 'task') {
  checkSlug(slug)
  const prefix = { task: 'queue-', merge: 'merge-', review: 'review-' }[kind]
  if (typeof prefix !== 'string') throw new QueueError(`bad kind: ${kind} (task, merge or review)`)
  return path.join(root, WORKTREE_DIR, `${prefix}${slug}`)
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

// Every link under root, never following one.
export function findLinks(root) {
  if (!exists(root)) return []
  if (isLink(root)) return [root]
  const found = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      throw new QueueError(`cannot inspect ${dir}: ${e.message}`)
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isSymbolicLink() || isLink(full)) found.push(full)
      else if (e.isDirectory()) stack.push(full)
    }
  }
  return found
}

function safeRel(rel) {
  const norm = path.normalize(rel)
  if (path.isAbsolute(norm) || norm.split(path.sep).includes('..') || norm === '.' || norm.split(path.sep).some(x => /^\.git$/i.test(x))) {
    throw new QueueError(`worktree_links entry must be a path inside the repo: '${rel}'`)
  }
  return norm
}

// Links the configured entries into an existing worktree. Only what git ignores is linked or
// copied: a tracked or unignored file (a .env someone forgot to ignore) could otherwise be
// committed from the worktree. Returns the lines to print and the paths linked.
export function linkInto(root, wt, links) {
  const out = []
  const linked = []
  for (const raw of links) {
    const rel = safeRel(raw)
    const src = path.join(root, rel)
    const dst = path.join(wt, rel)
    if (!exists(src)) continue
    assertLocal(root, src)
    assertLocal(wt, path.dirname(dst))
    if (!isIgnored(root, rel)) {
      out.push(`not linked: ${raw} (git does not ignore it, so a worker could commit it; ignore it first)`)
      continue
    }
    if (exists(dst)) {
      if (isLink(dst) && canonical(dst) !== canonical(src)) throw new QueueError('unexpected link: ' + dst)
      linked.push(toPosix(rel))
      continue
    }
    if (!isIgnored(wt, fs.statSync(src).isDirectory() ? rel + '/' : rel)) throw new QueueError('path is not ignored on this branch: ' + rel)
    linked.push(toPosix(rel))
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    if (fs.statSync(src).isDirectory()) {
      fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir')
      out.push(`linked ${raw}`)
    } else {
      fs.copyFileSync(src, dst)
      out.push(`copied ${raw}`)
    }
  }
  return { lines: out, linked }
}

// ---- The commit guard ----------------------------------------------------------------------
// Each task worktree gets its own core.hooksPath (a per-worktree setting, which needs
// extensions.worktreeConfig) pointing at .claude/queue/git-hooks/. Its pre-commit refuses
// .env files and anything linked from the main tree; every hook then runs the repository's
// own hook of the same name, so a repo's hooks (husky and the like) still run.

const HOOK_NAMES = [
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit',
  'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge',
  'pre-push', 'post-rewrite', 'reference-transaction', 'push-to-checkout', 'pre-auto-gc',
]

const CHAIN = `orig=$(git config --get queue.originalhooks)
[ -n "$orig" ] || orig="$(git rev-parse --git-common-dir)/hooks"
hook="$orig/$(basename "$0")"
if [ -f "$hook" ] && [ -x "$hook" ]; then exec "$hook" "$@"; fi
exit 0
`

// Use Git's NUL-delimited output directly. In particular a rename out of
// the configured Foresight area must also check the removed path.
const GUARD = `node - <<'QUEUE_GUARD'
const { execFileSync } = require("node:child_process")
const git = args => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
function values(key) {
  try { return git(["config", "--worktree", "--get-all", key]).trim().split("\\n").filter(Boolean) }
  catch (e) { if (e.status === 1) return []; throw e }
}
const links = values("queue.link")
const areas = values("queue.area")
const inside = (file, dir) => dir === "." || file === dir || file.startsWith(dir + "/")
const files = flags => git(["diff", "--cached", "--no-renames", "--name-only", "-z", ...flags]).split("\\0").filter(Boolean)
const outside = areas.length ? files([]).filter(f => !areas.some(a => inside(f, a))) : []
const blocked = files(["--diff-filter=ACMRT"]).filter(f => {
  const name = f.split("/").pop()
  return links.some(l => inside(f,l)) || (/^\\.env(?:$|\\.)/i.test(name) && !/^\\.env\\.(example|sample|template|dist)$/.test(name))
})
if (outside.length) console.error("task-queue: outside allowed Foresight areas:", outside)
if (blocked.length) console.error("task-queue: refused to commit .env files or files linked from the main tree:\\n  " + blocked.join("\\n  "))
if (outside.length || blocked.length) process.exit(1)
QUEUE_GUARD
guard_status=$?
[ "$guard_status" = 0 ] || exit "$guard_status"
`

function hookScript(name) {
  const head = '#!/bin/sh\n# Written by the task-queue plugin for its task worktrees. Do not edit.\n'
  return head + (name === 'pre-commit' ? GUARD : '') + CHAIN
}

export function hooksDir(root) {
  return path.join(queueDir(root), 'git-hooks')
}

function writeHooks(root) {
  const dir = hooksDir(root)
  fs.mkdirSync(dir, { recursive: true })
  for (const name of HOOK_NAMES) {
    const p = path.join(dir, name)
    const text = hookScript(name)
    assertLocal(root, p)
    if (!exists(p) || fs.readFileSync(p, 'utf8') !== text) fs.writeFileSync(p, text)
    fs.chmodSync(p, 0o755)
    fs.accessSync(p, fs.constants.X_OK)
  }
}

// Returns a line saying what was set up, or why not.
export function installGuard(root, wt, linked, areas = []) {
  if (git(['config', '--get', 'core.worktree'], root).out !== '') {
    throw new QueueError('commit guard unavailable: core.worktree is set')
  }
  // The repository's own hooks folder, read before this worktree gets its own setting.
  const original = git(['config', '--get', 'core.hooksPath'], root).out
  if (git(['config', '--get', 'extensions.worktreeConfig'], root).out !== 'true') {
    const r = git(['config', 'extensions.worktreeConfig', 'true'], root)
    if (r.code !== 0) throw new QueueError('commit guard unavailable: ' + r.err)
  }
  writeHooks(root)
  const set = (...args) => gitOk(['config', '--worktree', ...args], wt)
  set('core.hooksPath', toPosix(hooksDir(root)))
  if (original !== '') set('queue.originalhooks', original)
  for (const key of ['queue.link', 'queue.area']) {
    const unset = git(['config', '--worktree', '--unset-all', key], wt)
    if (![0, 5].includes(unset.code)) throw new QueueError(unset.err)
  }
  for (const area of areas) set('--add', 'queue.area', area)
  for (const l of linked) set('--add', 'queue.link', l)
  if (gitOk(['config', '--get', 'core.hooksPath'], wt) !== toPosix(hooksDir(root)) ||
      git(['config', '--get-all', 'queue.link'], wt).out !== linked.join('\n') ||
      git(['config', '--get-all', 'queue.area'], wt).out !== areas.join('\n')) {
    throw new QueueError('could not verify effective commit guard')
  }
  return 'commit guard on: .env files and linked paths cannot be committed'
}

// ---- Task base records ---------------------------------------------------------------------

export function recordPath(root, slug) {
  return path.join(queueDir(root), 'tasks', `${slug}.json`)
}

export function readRecord(root, slug) {
  try {
    return JSON.parse(fs.readFileSync(recordPath(root, slug), 'utf8'))
  } catch {
    return null
  }
}

// The slug of a task worktree from its path, or null for any other folder.
export function slugOf(root, wt) {
  const rel = path.relative(path.join(root, WORKTREE_DIR), path.resolve(wt))
  const m = /^queue-([a-z0-9][a-z0-9-]*)$/.exec(rel)
  return m ? m[1] : null
}

// A worktree has to be registered here AND carry the unique marker created
// in its private git directory. Git can walk out of an ordinary subfolder.
function ownerFile(root, wt) {
  return path.join(queueDir(root), 'owners', path.basename(wt) + '.json')
}

export function inspectTree(root, wt, expected, creating = false) {
  assertLocal(root, wt)
  const listing = gitOk(['worktree', 'list', '--porcelain', '-z'], root).split('\0\0')
  const entry = listing.map(row => row.split('\0')).find(row =>
    row[0].startsWith('worktree ') && path.relative(row[0].slice(9), wt) === '')
  if (!entry || entry.some(line => /^(locked|prunable)\b/.test(line))) {
    throw new QueueError('unregistered, locked or unavailable worktree: ' + wt)
  }
  const [top, common, dir] = gitOk(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir'], wt).split(/\r?\n/)
  if (canonical(top) !== canonical(wt) || canonical(common) !== canonical(path.join(root, '.git')) ||
      canonical(path.dirname(dir)) !== canonical(path.join(common, 'worktrees'))) {
    throw new QueueError('worktree belongs to a different checkout: ' + wt)
  }
  const marker = path.join(dir, 'task-queue-owner')
  const file = ownerFile(root, wt)
  const record = creating ? { ...expected, token: randomUUID() } : readJson(file)
  if (!record || (!creating && (!exists(marker) || fs.readFileSync(marker, 'utf8') !== record.token))) {
    throw new QueueError('no matching ownership record for ' + wt + '. Preserve this tree and inspect it with /queue-doctor.')
  }
  const branch = currentBranch(wt)
  if (record.branch ? branch !== record.branch || !entry.includes('branch refs/heads/' + branch)
    : branch || !entry.includes('detached') || commitAt(wt, 'HEAD') !== record.commit) {
    throw new QueueError('unexpected branch or detached commit at ' + wt)
  }
  if (expected && (expected.branch !== record.branch || expected.commit !== record.commit)) {
    throw new QueueError('worktree is for a different branch or commit: ' + wt)
  }
  if (creating) {
    fs.writeFileSync(marker, record.token, { flag: 'wx' })
    saveJson(file, record)
  }
  return record
}

export function addTree(root, wt, args, expected) {
  assertLocal(root, wt)
  if (exists(wt)) throw new QueueError('occupied worktree path: ' + wt)
  gitOk(['worktree', 'add', ...args], root)
  inspectTree(root, wt, expected, true)
}

export function create(root, slug, { base, resume = false, id } = {}) {
  const cfg = loadConfig(root)
  const wt = worktreePath(root, slug)
  const old = readRecord(root, slug)
  const branch = (resume && old?.branch) || cfg.branch_prefix + slug
  gitOk(['check-ref-format', '--branch', branch], root)
  const queued = readQueue(root, { optional: true })
  const matching = queued.filter(t => t.notes.branch?.[0] === branch)
  if (matching.some(t => t.notes.id) && !id) throw new QueueError('supply the recorded --id for ' + branch)
  const task = id && matching.find(t => t.notes.id?.[0] === id)
  if (id && (matching.length !== 1 || !task || task.invalid || task.notes.branch?.[0] !== branch || task.notes.slug?.[0] !== slug ||
      task.tag !== 'running' || task.question)) throw new QueueError('task id, branch, slug and running state must match')
  let areas = []
  if (task?.notes.foresight) {
    const state = readJson(path.join(queueDir(root), 'foresight', 'state.json'))
    if (state?.night !== task.notes.foresight[0] || !state?.bound?.includes(id)) throw new QueueError('missing build reservation')
    areas = cfg.foresight_areas.map(a => toPosix(path.normalize(a)).replace(/\/$/, ''))
  }
  const has = git(['show-ref', '--verify', '--quiet', 'refs/heads/' + branch], root).code === 0
  if (has && !resume) throw new QueueError('branch ' + branch + ' already exists. A new task needs a title that differs from earlier ones')
  if (resume) {
    if (!has || !old?.base) throw new QueueError('missing resume branch or base record for ' + branch)
    const tasks = matching
    if (tasks.length !== 1 || (old.id && (tasks[0].notes.id?.[0] !== old.id || (id && id !== old.id)))) {
      throw new QueueError('no task in queue.md has "> branch: ' + branch + '" with unique matching ownership')
    }
    gitOk(['merge-base', '--is-ancestor', old.base, 'refs/heads/' + branch], root)
  }
  const ref = base || cfg.base_branch
  const record = resume ? old : { branch, id, base: commitAt(root, ref), base_ref: ref, created: new Date().toISOString() }
  const lines = []
  if (exists(wt)) {
    if (!resume) throw new QueueError('occupied worktree path: ' + wt)
    inspectTree(root, wt, { branch })
    lines.push('EXISTS ' + wt)
  } else {
    addTree(root, wt, resume ? [wt, branch] : ['-b', branch, wt, record.base], { branch })
  }
  saveJson(recordPath(root, slug), record)
  const result = linkInto(root, wt, cfg.worktree_links)
  lines.push(...result.lines, installGuard(root, wt, result.linked, areas))
  lines.push(`BASE ${record.base} (${record.base_ref})`, `${resume ? 'RESUMED' : 'CREATED'} ${wt} on ${branch}`)
  return { lines, code: 0 }
}

export function createReview(root, slug, ref) {
  const cfg = loadConfig(root)
  if (!ref) throw new QueueError('a review worktree needs --base')
  const wt = worktreePath(root, slug, 'review')
  const commit = commitAt(root, ref)
  if (exists(wt)) {
    inspectTree(root, wt, { commit })
    throw new QueueError('occupied review worktree. Preserve it and choose a new review slug: ' + wt)
  }
  addTree(root, wt, ['--detach', wt, commit], { commit })
  const lines = linkInto(root, wt, cfg.worktree_links).lines
  lines.push(`CREATED ${wt} at ${commit} (${ref}, detached)`)
  return { lines, code: 0 }
}

export function link(root, slug, kind) {
  const wt = worktreePath(root, slug, kind)
  inspectTree(root, wt)
  return { lines: [...linkInto(root, wt, loadConfig(root).worktree_links).lines, 'LINKED ' + wt], code: 0 }
}

export function remove(root, slug, kind = 'task', { discard = false } = {}) {
  const lines = []
  const cfg = loadConfig(root)
  const wt = worktreePath(root, slug, kind)
  process.chdir(root)
  if (!exists(wt)) return { lines: ['ABSENT'], code: 0 }
  const owner = inspectTree(root, wt)
  // Recheck all configured links before unlinking even the first one.
  for (const rel of cfg.worktree_links.map(safeRel)) {
    const dst = path.join(wt, rel)
    assertLocal(wt, path.dirname(dst))
    if (isLink(dst) && canonical(dst) !== canonical(path.join(root, rel))) throw new QueueError('unexpected link: ' + dst)
  }
  // 0. Work that is not committed would be lost with the folder: refuse, unless asked to
  //    throw it away.
  // --branch puts a "## ..." line first, so the trimmed output keeps each file line's columns.
  const status = git(['-c', 'core.quotePath=false', 'status', '--porcelain', '--branch', '--untracked-files=all', '--ignore-submodules=none'], wt)
  const dirty = status.code === 0 ? status.out.split(/\r?\n/).filter(l => l.trim() !== '' && !l.startsWith('##')) : []
  if (status.code !== 0) {
    return { lines: [`FAILED could not read git status in ${wt}: ${status.err}; nothing deleted`], code: 1 }
  }
  if (dirty.length > 0 && !discard) {
    lines.push(`FAILED ${wt} has uncommitted changes, nothing deleted. Commit them first, or pass --discard to throw them away:`)
    for (const l of dirty.slice(0, 20)) lines.push(`  ${l}`)
    if (dirty.length > 20) lines.push(`  ... ${dirty.length - 20} more`)
    return { lines, code: 1 }
  }
  if (dirty.length > 0) lines.push(`discarding ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'}`)

  // 1. Unlink the links create made. Only the link goes, never what it points at.
  for (const raw of cfg.worktree_links) {
    const dst = path.join(wt, safeRel(raw))
    if (!isLink(dst)) continue
    try {
      fs.unlinkSync(dst)
    } catch {
      try {
        fs.rmdirSync(dst)
      } catch (e) {
        lines.push(`FAILED unlink ${raw}: ${e.message}`)
        continue
      }
    }
    lines.push(`unlinked ${raw}`)
  }

  // 2. Safety gate: no link may be left anywhere in the worktree, or a delete could reach
  //    through it into the main tree.
  const left = findLinks(wt)
  if (left.length > 0) {
    lines.push('FAILED safety gate: links still in the worktree, nothing deleted:')
    for (const l of left) lines.push(`  ${l}`)
    return { lines, code: 1 }
  }

  // A failed Git operation never authorizes a recursive filesystem delete.
  inspectTree(root, wt, owner)
  gitOk(['worktree', 'remove', ...(discard ? ['--force'] : []), wt], root)
  if (exists(wt)) throw new QueueError('folder left in use: ' + wt)
  fs.rmSync(ownerFile(root, wt), { force: true })
  const kept = { merge: 'target branch kept', review: 'no branch' }[kind] ?? 'branch ' + owner.branch + ' kept'
  lines.push(`REMOVED ${wt} (${kept})`)
  return { lines, code: 0 }
}
