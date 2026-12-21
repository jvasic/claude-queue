#!/usr/bin/env node
// The task-queue plugin's one script. Run it from anywhere inside the repository, a task
// worktree included: it always works on the main working tree's .claude/queue/ folder.
//
//   queue.mjs root                                  print the main working tree
//   queue.mjs init [--preset none|python|node|mixed]
//   queue.mjs notes migrate --lease <id> | notes check
//   queue.mjs lock status|acquire|refresh|release|recover [--lease <id>]
//   queue.mjs limit status|clear                    the usage-limit pause
//   queue.mjs worktree create --slug <s> [--base <ref>] [--resume]
//   queue.mjs worktree create --kind review --slug <s> --base <ref>
//   queue.mjs worktree remove|path|link --slug <s> [--kind task|merge|review]
//   queue.mjs foresight check                       may foresight start a round now, and its budget
//   queue.mjs review split --target <ref> [--base <ref>] [--parts <n>]   divide a diff for a swarm
//   queue.mjs check --worktree <path> [--tests <a,b>] [--base <ref>]
//   queue.mjs check --worktree <path> --full [--wait-minutes <n>]   full suite, in the background
//   queue.mjs check --wait <run id> [--wait-minutes <n>]            wait for it again
//   queue.mjs config show | get <key> | set <key> <value>
//   queue.mjs hook prompt-submit|session-end|pre-tool-use   (reads the hook's JSON on stdin)
import { describe, getPath, loadConfig, parseValue, setSetting } from './lib/config.mjs'
import { check, runFull, waitFull } from './lib/check.mjs'
import { merge } from './lib/merge.mjs'
import { doctor, preview } from './lib/inspect.mjs'
import { bind, handle, readStdin } from './lib/hooks.mjs'
import { init } from './lib/init.mjs'
import { limit } from './lib/limit.mjs'
import { lock } from './lib/lock.mjs'
import { notes } from './lib/notes.mjs'
import { QueueError, mainRoot } from './lib/repo.mjs'
import { check as foresightCheck } from './lib/foresight.mjs'
import { split } from './lib/review.mjs'
import { create, createReview, link, remove, worktreePath } from './lib/worktree.mjs'

const USAGE = `usage: queue.mjs <command>
  root
  init [--preset none|python|node|mixed]
  notes migrate --lease <id> [--session <id>] | notes check
  lock status|acquire|refresh|release|recover [--lease <id>]
  limit status|clear
  worktree create --slug <slug> [--base <ref>] [--resume] [--id <task>]
  worktree create --kind review --slug <slug> --base <ref>
  worktree remove --slug <slug> [--kind task|merge|review] [--discard]
  worktree path|link --slug <slug> [--kind task|merge|review]
  review split --target <ref> [--base <ref>] [--parts <n>]
  doctor | preview [branch or task id]
  bind --id <task> --agent <agent> [--folder <path>] [--no-worktree] [--push]
  merge plan|start --target <batch> [branches...] [--expect <plan>]
  merge next|continue|finish|resume|abandon --run <round> [--check <full-run>] [--lease <id>]
  foresight check|begin|reserve|stop [--items N]
  check --worktree <path> [--tests <a,b>] [--base <ref>]
  check --worktree <path> --full [--wait-minutes <n>]
  check --wait <run id> [--wait-minutes <n>]
  config show | get <key> | set <key> <value>
  hook prompt-submit|session-end|pre-tool-use`

// --name value pairs and bare words. Repeated --tests values accumulate.
function parseArgs(argv) {
  const words = []
  const opts = { tests: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s)
      const flag = ['full', 'resume', 'discard', 'include-generated', 'no-worktree', 'push'].includes(k)
      if (!/^[a-z][a-z-]*$/.test(k) || (flag && inline !== undefined)) throw new QueueError('invalid option ' + a)
      if (!flag && inline === undefined && argv[i + 1]?.startsWith('--')) throw new QueueError('--' + k + ' needs a value')
      const v = flag ? true : (inline ?? argv[++i])
      if (v === undefined) throw new QueueError(`--${k} needs a value`)
      if (k === 'tests') opts.tests.push(v)
      else {
        const name = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
        if (name in opts) throw new QueueError('duplicate or invalid option --' + k)
        opts[name] = v
      }
    } else words.push(a)
  }
  return { words, opts }
}

function validateArgs(cmd, words, opts) {
  const sub = words[0]
  const schemas = {
    root: [0], init: [0, 'preset'], lock: [1, 'session lease'],
    notes: [1, sub === 'migrate' ? 'session lease' : ''],
    limit: [1], config: [sub === 'set' ? Infinity : sub === 'get' ? 2 : 1],
    worktree: [1, 'kind slug ' + (sub === 'create' ? 'base resume id' : sub === 'remove' ? 'discard' : '')],
    check: [0, opts.wait ? 'wait waitMinutes' : opts.full ? 'full worktree waitMinutes' : 'worktree tests base'],
    review: [1, 'target base parts includeGenerated'],
    doctor: [0], preview: [1], bind: [0, 'id agent folder noWorktree push session lease'],
    merge: [Infinity, 'target session lease run check expect'], foresight: [1, 'session lease items'],
  }
  if (!Object.hasOwn(schemas, cmd)) return
  const [max, names = ''] = schemas[cmd]
  if (words.length > max && !(cmd === 'worktree' && !opts.slug && words.length === 2)) throw new QueueError('unexpected argument: ' + words[max])
  for (const key of Object.keys(opts)) {
    if (key === 'tests' && !opts.tests.length) continue
    if (!names.split(' ').includes(key)) throw new QueueError('unexpected option: ' + key)
  }
  if (opts.waitMinutes !== undefined && !(Number.isFinite(+opts.waitMinutes) && +opts.waitMinutes >= 0)) throw new QueueError('bad wait time')
}

async function main(argv) {
  const [cmd, ...rest] = argv
  if (cmd === 'hook') {
    // A hook must never fail the session: swallow everything.
    try {
      const out = handle(rest[0], await readStdin())
      if (out) process.stdout.write(out)
    } catch {}
    return 0
  }
  if (cmd === 'check-run') {
    // The background full-suite process started by check --full.
    runFull(mainRoot(), rest[0])
    return 0
  }
  const { words, opts } = parseArgs(rest)
  validateArgs(cmd, words, opts)
  const say = lines => {
    for (const l of [].concat(lines)) console.log(l)
  }
  switch (cmd) {
    case 'notes':
      say(notes(mainRoot(), words[0], opts))
      return 0
    case 'doctor':
      say(doctor(mainRoot()))
      return 0
    case 'preview':
      say(preview(mainRoot(), words[0]))
      return 0
    case 'bind':
      say(bind(mainRoot(), opts))
      return 0
    case 'merge':
      say(merge(mainRoot(), words, opts))
      return 0
    case 'root':
      say(mainRoot())
      return 0
    case 'init':
      say(init(mainRoot(), { preset: opts.preset ?? 'none' }))
      return 0
    case 'lock': {
      const [line, code] = lock(mainRoot(), words[0], process.env, opts)
      say(line)
      return code
    }
    case 'limit': {
      const [line, code] = limit(mainRoot(), words[0])
      say(line)
      return code
    }
    case 'worktree': {
      const root = mainRoot()
      const action = words[0]
      if (opts.slug === undefined) {
        const hint = words[1] ? ` (write --slug ${words[1]})` : ''
        throw new QueueError(`worktree ${action ?? '<action>'} needs --slug <slug>${hint}`)
      }
      const kind = opts.kind ?? 'task'
      if (action === 'path') {
        say(worktreePath(root, opts.slug, kind))
        return 0
      }
      let r
      if (action === 'create') {
        if (kind === 'review' && opts.resume) throw new QueueError('review does not support resume')
        if (kind === 'review') r = createReview(root, opts.slug, opts.base)
        else if (kind !== 'task') throw new QueueError('create is for task and review worktrees; merge start creates private integration worktrees')
        else r = create(root, opts.slug, { base: opts.base, resume: opts.resume === true, id: opts.id })
      } else if (action === 'remove') r = remove(root, opts.slug, kind, { discard: opts.discard === true })
      else if (action === 'link') r = link(root, opts.slug, kind)
      else throw new QueueError(`unknown worktree action: ${action} (create, remove, path, link)`)
      say(r.lines)
      return r.code
    }
    case 'foresight': {
      const r = foresightCheck(mainRoot(), { ...opts, action: words[0], items: Number(opts.items) })
      say(r.lines)
      return r.code
    }
    case 'review': {
      if (words[0] !== 'split') throw new QueueError('review split --target <ref> [--base <ref>] [--parts <n>]')
      const parts = opts.parts === undefined ? 1 : Number(opts.parts)
      const r = split(mainRoot(), { target: opts.target, base: opts.base, parts, includeGenerated: opts.includeGenerated })
      say(r.lines)
      return r.code
    }
    case 'check': {
      const waitMinutes = opts.waitMinutes === undefined ? undefined : Number(opts.waitMinutes)
      if (opts.wait) return waitFull(mainRoot(), opts.wait, { waitMinutes })
      return check(mainRoot(), { worktree: opts.worktree, tests: opts.tests, base: opts.base ?? '', full: opts.full === true, waitMinutes })
    }
    case 'config': {
      const root = mainRoot()
      if (!words[0] || words[0] === 'show') say(describe(root))
      else if (words[0] === 'get') say(words[1]?.split('.')[0] === 'check_env' ? '<masked>' : JSON.stringify(getPath(loadConfig(root), words[1] ?? ''), null, 2) ?? 'undefined')
      else if (words[0] === 'set') {
        if (words.length < 3) throw new QueueError('config set <key> <value>')
        const value = parseValue(words.slice(2).join(' '))
        setSetting(root, words[1], value)
        say(`SET ${words[1]} = ${words[1] === 'check_env' ? '<masked>' : JSON.stringify(value)}`)
      } else throw new QueueError(`unknown config action: ${words[0]} (show, get, set)`)
      return 0
    }
    default:
      say(USAGE)
      return cmd ? 2 : 0
  }
}

main(process.argv.slice(2)).then(
  code => {
    process.exitCode = code
  },
  e => {
    if (e instanceof QueueError) {
      console.log(`FAILED ${e.message}`)
      process.exitCode = 1
    } else {
      console.error(e)
      process.exitCode = 2
    }
  },
)
