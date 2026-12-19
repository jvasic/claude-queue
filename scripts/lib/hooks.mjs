// The plugin's command hooks. hooks/hooks.json starts Node for them only in a repository with
// a queue (a cheap file test in the shell comes first), and they always exit 0.
//   prompt-submit (UserPromptSubmit): in the coordinator's session, refresh the lock and note
//     when the user last wrote (for foresight; the pane's own [task-queue] prompts do not count).
//   session-end (SessionEnd): when the coordinator's session ends, drop its marker and release
//     the lock.
//   pre-tool-use (PreToolUse, safety_hooks): for a queue worker only (a subagent whose id is a
//     task's "> agent:" in queue.md, with task-scoped grants), refuse git push, git stash,
//     staging everything, git changes outside its worktree, and file writes outside its
//     worktree, the temp folders, .claude/queue/research/ and safety_allow. A review swarm
//     reviewer ("> review:") may write in its review worktree, a contract writer ("> contract:"
//     with no branch) in .claude/queue/contracts/. The user's own sessions and every other
//     subagent are never touched.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadConfig } from './config.mjs'
import { claimBuild, notePrompt } from './foresight.mjs'
import { assertOwner, lock, markerPath, ownership, serialized } from './lock.mjs'
import { readQueue } from './queuefile.mjs'
import { canonical, exists, git, isInside, mainRootFast, queueDir, QueueError, readJson, saveJson } from './repo.mjs'
import { worktreePath } from './worktree.mjs'

export { markerPath }

const workerType = input => /^(task-queue:)?queue-worker$/.test(input.agent_type ?? '')

function bindingFile(root, id) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new QueueError('invalid agent id')
  return path.join(queueDir(root), 'bindings', id + '.json')
}

export function bind(root, opts) {
  return serialized(root, () => {
    const { lease } = assertOwner(root, opts)
    const all = readQueue(root)
    const tasks = all.filter(t => t.notes.id?.[0] === opts.id)
    if (!opts.agent || !opts.id || tasks.length !== 1 || tasks[0].invalid) throw new QueueError('need a unique task and agent')
    const task = tasks[0]
    if (task.tag !== 'running' || task.notes.agent?.[0] !== opts.agent) throw new QueueError('agent must match the running task')
    if (task.question || all.filter(t => t.notes.agent?.[0] === opts.agent).length !== 1) throw new QueueError('open question or ambiguous agent')
    const role = task.notes.role?.[0] ?? 'worker'
    if (!['worker','review','contract','scout'].includes(role)) throw new QueueError('unknown task role')
    const slug = task.notes.slug?.[0]
    const cfg = loadConfig(root)
    const auto = !!task.notes.foresight || role === 'scout'
    if (auto && (opts.folder || opts.push || (opts.noWorktree && role !== 'scout'))) throw new QueueError('Foresight cannot have workspace or push exceptions')
    if ((opts.folder || opts.push) && role !== 'worker') throw new QueueError('only a worker can have workspace or push exceptions')
    const folder = opts.folder && canonical(path.resolve(root, opts.folder))
    if (folder && !fs.statSync(folder).isDirectory()) throw new QueueError('folder must be an existing directory')
    let workspace
    if (role === 'contract') workspace = path.join(queueDir(root), 'contracts')
    else if (role === 'review') workspace = worktreePath(root, slug, 'review')
    else if (role !== 'scout' && !opts.noWorktree) workspace = worktreePath(root, slug)
    if (opts.noWorktree && task.notes.branch) throw new QueueError('a folder-only task cannot own a queue branch')
    if (auto && role === 'worker') {
      if (!slug?.startsWith('foresight-')) throw new QueueError('expected a foresight- slug')
      claimBuild(root, cfg, opts.id, task.notes.foresight[0])
    }
    const grant = { id: opts.id, lease, role, slug, workspace, folder, push: !!opts.push, auto,
      areas: auto ? cfg.foresight_areas : [] }
    const file = bindingFile(root, opts.agent)
    const existing = readJson(file)
    if (existing && existing.id !== grant.id) throw new QueueError('agent already belongs to another task')
    saveJson(file, grant)
    return 'BOUND ' + opts.id + ' ' + (workspace || 'no worktree') + (folder ? ' + ' + folder : '')
  })
}

// Returns what the hook prints (a JSON decision for pre-tool-use), or ''.
export function handle(event, input) {
  if (!input || typeof input.session_id !== 'string' || input.session_id === '') return ''
  let root
  try {
    root = mainRootFast(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd())
  } catch {
    return ''
  }
  // Only a repository set up with /queue-init.
  if (!exists(path.join(queueDir(root), 'config.json'))) return ''
  if (event === 'prompt-submit' || event === 'session-end') {
    if (ownership(root)?.owner === input.session_id) {
      const action = event === 'session-end' ? 'release' : 'refresh'
      const [, code] = lock(root, action, { CLAUDE_CODE_SESSION_ID: input.session_id })
      if (!code && action === 'refresh') notePrompt(root, input.prompt)
    }
  } else if (event === 'pre-tool-use') {
    let why
    try { why = refusal(root, input) }
    catch (e) { if (workerType(input)) why = 'could not verify task: ' + e.message }
    if (why) {
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `task-queue safety: ${why} Stop and report this as a refused tool call in your report; do not work around it. The coordinator can bind an approved folder or a specific permission.`,
        },
      })
    }
  }
  return ''
}

const MUTATING_GIT = /^(?:add|checkout|switch|reset|commit|merge|rebase|cherry-pick|revert|clean|restore|rm|mv|am|apply|pull)$/
const BRANCH_CHANGE = /^(?:-d|-D|--delete|-m|-M|--move|-f|--force)$/

// The dirs a worker may write in.
function allowedDirs(root, cfg, wt, grant) {
  const dirs = [wt, path.join(queueDir(root), 'research')]
  if (grant?.folder) dirs.push(grant.folder)
  if (!grant?.auto) {
    for (const p of cfg.safety_allow ?? []) dirs.push(canonical(path.resolve(root, p)))
  }
  return dirs.filter(Boolean)
}

// A checkout under the temporary directory is still a checkout. Never
// treat an ancestor temp allowance as authority over the whole project.
function permitted(root, candidate, dirs, grant, file = false) {
  const abs = canonical(candidate)
  const research = path.join(queueDir(root), 'research')
  if (isInside(abs, queueDir(root)) && !isInside(abs, research) &&
      !(grant?.role === 'contract' && isInside(abs, path.join(queueDir(root), 'contracts')))) return false
  if (file && !isInside(candidate, root) && !isInside(abs, root) && !grant?.auto &&
      [os.tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR].some(p => p && isInside(abs, canonical(p)))) return true
  if (file && grant?.auto && !isInside(abs, research) && grant.areas.length) {
    return !!grant.workspace && grant.areas.some(dir => isInside(abs, path.resolve(grant.workspace, dir)))
  }
  if (!file && grant && isInside(candidate, grant.folder || path.join(queueDir(root), 'research'))) {
    // A subfolder may share the main checkout's Git index.
    const top = git(['rev-parse','--show-toplevel'], abs)
    if (top.code || !grant.folder || !isInside(canonical(top.out), grant.folder)) return false
  }
  return dirs.some(d => isInside(abs, d))
}

// Splits a shell line into simple commands at && || ; | and newlines outside quotes, and each
// command into words with their quotes removed.
export function splitLine(line) {
  const commands = []
  let words = []
  let word = ''
  let inWord = false
  let quote = ''
  const endWord = () => {
    if (inWord) words.push(word)
    word = ''
    inWord = false
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = ''
      else word += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      inWord = true
    } else if (c === '&' && line[i + 1] === '&') {
      endCommand()
      i++
    } else if (c === '|' || c === ';' || c === '\n' || c === '\r') {
      endCommand()
      if (c === '|' && line[i + 1] === '|') i++
    } else if (c === ' ' || c === '\t') endWord()
    else {
      word += c
      inWord = true
    }
  }
  endCommand()
  return commands
}

// Git Bash spells C:\x as /c/x.
function native(p) {
  const m = process.platform === 'win32' ? /^\/([a-zA-Z])(\/.*)?$/.exec(p) : null
  return m ? `${m[1]}:${m[2] ?? '/'}` : p
}

const SHELLS =/^(?:.*[\\/])?(?:bash|sh|zsh|dash|powershell|pwsh|cmd)(?:\.exe)?$/i

// Each simple command of a shell line, with the folder it runs in as far as "cd x" says.
// Variables assigned on the line (NAME=value, export NAME=value, PowerShell $name = value) are
// expanded; a word that still holds a variable is unknown. A command run through
// `bash -c "..."` and the like is read too.
export function commands(line, cwd, vars = {}) {
  const out = []
  let dir = cwd
  const expand = w =>
    w.replace(/\$\{(\w+)\}|\$env:(\w+)|\$(\w+)/g, (m, a, b, c) => vars[a ?? b ?? c] ?? m)
  for (const raw of splitLine(line)) {
    let words = raw.map(expand)
    // PowerShell: $name = value
    if (/^\$\w+$/.test(raw[0] ?? '') && words[1] === '=' && words.length >= 3) {
      vars[raw[0].slice(1)] = words.slice(2).join(' ')
      continue
    }
    if (words[0] === 'export') words = words.slice(1)
    while (/^\w+=/.test(words[0] ?? '')) {
      const [name, ...rest] = words[0].split('=')
      vars[name] = rest.join('=')
      words = words.slice(1)
    }
    if (words.length === 0) continue
    if (words[0] === 'cd' || words[0] === 'Set-Location' || words[0] === 'pushd') {
      if (words[1]) dir = /\$|%/.test(words[1]) ? null : path.resolve(dir ?? cwd, native(words[1]))
      continue
    }
    const shell = SHELLS.test(words[0]) ? words.findIndex(w => /^(?:-c|-Command|\/c)$/i.test(w)) : -1
    if (shell > 0 && words[shell + 1] !== undefined) {
      out.push(...commands(words.slice(shell + 1).join(' '), dir ?? cwd, vars))
      continue
    }
    out.push({ words, dir })
  }
  return out
}

function gitRefusal(words, dir, allowed, push) {
  const i = words.findIndex(w => /(^|[\\/])git(\.exe)?$/i.test(w))
  if (i < 0) return ''
  // null: the folder is not known (a variable the line did not set).
  let where = dir
  let j = i + 1
  while (j < words.length && words[j].startsWith('-')) {
    if (words[j] === '-C' && words[j + 1] !== undefined) {
      where = where === null || /\$|%/.test(words[j + 1]) ? null : path.resolve(where, native(words[j + 1]))
      j += 2
    } else if (words[j] === '-c') j += 2
    else j += 1
  }
  const sub = words[j] ?? ''
  const args = words.slice(j + 1)
  if (sub === 'push' && (!push || where === null || !allowed(where))) return 'workers never push.'
  if (sub === 'stash') return 'workers never use git stash.'
  if (sub === 'add' && args.some(a => a === '-A' || a === '--all' || a === '.' || a === '-u' || a === '--update' || a === ':/')) {
    return 'stage the files you changed by name (git add <paths>), never everything.'
  }
  if (sub === 'branch' && args.some(a => BRANCH_CHANGE.test(a))) {
    return 'workers never delete, move or reset branches.'
  }
  if (sub === 'update-ref' || sub === 'symbolic-ref') return 'workers never rewrite refs by hand.'
  if (sub === 'worktree' && /^(?:add|move|remove|prune|repair)$/.test(args[0] ?? '')) {
    return 'workers never manage worktrees with git; the queue script makes and removes yours.'
  }
  if (MUTATING_GIT.test(sub) && (where === null || !allowed(where))) {
    return `git ${sub} would change ${where}, outside your worktree.`
  }
  return ''
}

// Only queue-managed workers are subject to these command checks. Administrative
// actions, especially changing the scope itself, belong to the coordinator.
function queueRefusal(words, grant) {
  const i = words.findIndex(w => /(?:^|[\\/])queue\.mjs$/i.test(w))
  if (i < 0) return ''
  const [command, action, ...args] = words.slice(i + 1)
  if (['root', 'check', 'preview', 'doctor'].includes(command) || (command === 'config' && action === 'get')) return ''
  if (command === 'worktree' && grant.workspace && ['create','path','remove'].includes(action)) {
    const option = key => args[args.indexOf(key) + 1]
    if (args.includes('--slug') && option('--slug') === grant.slug &&
        (args.includes('--kind') ? option('--kind') : 'task') === (grant.role === 'review' ? 'review' : 'task') &&
        ['worker','review'].includes(grant.role) && (!args.includes('--discard') || grant.role === 'review')) return ''
  }
  return 'queue administration or another task’s workspace requires the coordinator.'
}

export function refusal(root, input) {
  if (typeof input.agent_id !== 'string' || input.agent_id === '') return ''
  const cfg = loadConfig(root)
  const managed = workerType(input)
  const grant = readJson(bindingFile(root, input.agent_id))
  const task = readQueue(root).find(t => t.notes.agent?.[0] === input.agent_id)
  if (!task && !managed && !grant) return ''
  if ((managed || grant) && (!task || task.invalid || !grant || task.notes.id?.[0] !== grant.id ||
      grant.lease !== ownership(root)?.lease || task.tag !== 'running')) {
    return 'worker registration is missing or no longer active.'
  }
  if (cfg.safety_hooks === false && !grant?.auto) return ''
  if (task.invalid) return task.invalid
  const branch = task.notes.branch?.[0] ?? ''
  let wt = grant?.workspace
  if (!grant) {
    if (task.notes.review) wt = worktreePath(root, task.notes.slug?.[0] ?? '', 'review')
    else if (task.notes.contract && !branch) wt = path.join(queueDir(root), 'contracts')
    else if (branch.startsWith(cfg.branch_prefix)) wt = worktreePath(root, branch.slice(cfg.branch_prefix.length))
  }
  const access = grant ?? (task.notes.contract && !branch ? { role: 'contract' } : undefined)
  const allowed = allowedDirs(root, cfg, wt, access)
  const cwd = input.cwd || root
  const ti = input.tool_input ?? {}
  const tool = input.tool_name
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const file = ti.file_path ?? ti.notebook_path
    if (typeof file !== 'string') return ''
    const abs = path.resolve(cwd, file)
    if (!permitted(root, abs, allowed, access, true)) {
      return `${abs} is outside your worktree${wt ? ` (${wt})` : ''}.`
    }
    return ''
  }
  if (tool === 'Bash' || tool === 'PowerShell') {
    for (const c of commands(String(ti.command ?? ''), cwd)) {
      const why = (grant && queueRefusal(c.words, grant)) || gitRefusal(c.words, c.dir, p => permitted(root, p, allowed, access), grant?.push)
      if (why) return why
    }
  }
  return ''
}

export async function readStdin() {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
