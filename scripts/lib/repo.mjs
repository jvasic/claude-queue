// Finding the main repository and running git, shared by every command.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// Queue state lives in .claude/queue/, worktrees in .claude/worktrees/. Both are kept out of
// git through .git/info/exclude, never through a tracked file. claude-queue/ is where 0.1
// kept the state; init moves it.
export const QUEUE_DIR = path.join('.claude', 'queue')
export const LEGACY_QUEUE_DIR = 'claude-queue'
export const WORKTREE_DIR = path.join('.claude', 'worktrees')

export class QueueError extends Error {}

export function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw new QueueError(`could not run git: ${r.error.message}`)
  return { code: r.status ?? 1, out: args.includes('-z') ? (r.stdout ?? '') : (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }
}

export function gitOk(args, cwd) {
  const r = git(args, cwd)
  if (r.code !== 0) throw new QueueError(`git ${args.join(' ')} failed: ${r.err || r.out}`)
  return r.out
}

// The main working tree, also when called from inside a linked worktree: the parent of the
// common .git directory.
export function mainRoot(cwd = process.cwd()) {
  const r = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd)
  if (r.code !== 0) throw new QueueError(`not inside a git repository: ${cwd}`)
  const common = path.resolve(r.out)
  if (path.basename(common) !== '.git') {
    throw new QueueError(`unsupported repository layout (bare or separate git dir): ${common}`)
  }
  return path.dirname(common)
}

// The same answer without starting git, for the hooks, which must finish fast: walk up to the
// first .git; a folder is the main tree's, a file points into .git/worktrees/<name>, whose
// commondir names the main .git. Falls back to mainRoot when the layout is anything else.
export function mainRootFast(cwd) {
  let dir = path.resolve(cwd)
  for (;;) {
    const dotGit = path.join(dir, '.git')
    let st = null
    try {
      st = fs.statSync(dotGit)
    } catch {}
    if (st?.isDirectory()) return dir
    if (st?.isFile()) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))
        const gitdir = path.resolve(dir, m[1].trim())
        const common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim())
        if (path.basename(common) === '.git') return path.dirname(common)
      } catch {}
      return mainRoot(cwd)
    }
    const up = path.dirname(dir)
    if (up === dir) return mainRoot(cwd)
    dir = up
  }
}

export function queueDir(root) {
  return path.join(root, QUEUE_DIR)
}

export function legacyQueueDir(root) {
  return path.join(root, LEGACY_QUEUE_DIR)
}

// .git/info/exclude of the main repository: local ignore rules, never committed.
export function excludeFile(root) {
  return path.join(root, '.git', 'info', 'exclude')
}

// Whether git ignores the path (relative to root) by any of its rules: .gitignore files,
// .git/info/exclude, core.excludesFile. A tracked path is never ignored.
export function isIgnored(root, rel) {
  return git(['check-ignore', '-q', '--', toPosix(rel)], root).code === 0
}

// Whether the path is inside dir (or is dir), comparing resolved paths, case-insensitively
// on Windows.
export function isInside(child, dir) {
  const fold = s => (process.platform === 'win32' ? s.toLowerCase() : s)
  const rel = path.relative(fold(path.resolve(dir)), fold(path.resolve(child)))
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
}

export function currentBranch(cwd) {
  const r = git(['branch', '--show-current'], cwd)
  return r.code === 0 ? r.out : ''
}

export function exists(p) {
  try {
    fs.lstatSync(p)
    return true
  } catch {
    return false
  }
}

export function toPosix(p) {
  return p.split(path.sep).join('/')
}

export function canonical(p) {
  let dir = path.resolve(p)
  const tail = []
  for (;;) {
    try {
      fs.lstatSync(dir)
      break
    } catch (e) {
      if (e.code !== 'ENOENT' || path.dirname(dir) === dir) throw e
      tail.unshift(path.basename(dir))
      dir = path.dirname(dir)
    }
  }
  return path.join(fs.realpathSync(dir), ...tail)
}

export function assertLocal(root, p) {
  const rel = path.relative(root, p)
  if (!isInside(p, root) || path.relative(canonical(p), path.join(canonical(root), rel)) !== '') {
    throw new QueueError('unexpected link or path outside repository: ' + p)
  }
}

export function commitAt(root, ref) {
  return gitOk(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], root)
}

export function atomicWrite(file, contents) {
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp'
  fs.writeFileSync(tmp, contents, { flag: 'wx' })
  try {
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n')
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw new QueueError('cannot read ' + file + ': ' + e.message)
  }
}

// Serialize short state updates. Never unlink another process's guard on a timeout.
export function exclusive(file, action) {
  for (let i = 0; ; i++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' })
      break
    } catch (e) {
      if (e.code !== 'EEXIST' || i >= 100) throw new QueueError('state busy, check owner of ' + file)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try { return action() } finally { fs.unlinkSync(file) }
}
