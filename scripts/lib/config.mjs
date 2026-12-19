// config.json: defaults, reading, the settings /queue-options shows, and validated writes.
import fs from 'node:fs'
import path from 'node:path'

import { validHours } from './foresight.mjs'
import { QueueError, assertLocal, queueDir, saveJson } from './repo.mjs'

export const DEFAULT_MODEL_RULES = [
  {
    when: 'small, clearly scoped work: one page, one endpoint, copy or styling, a contained bug fix, with a prompt that leaves little to interpret; never security, data, money, migrations, changes across several areas or vague prompts',
    model: 'sonnet',
  },
  { when: 'default', model: 'opus' },
]

export const DEFAULTS = {
  base_branch: 'main',
  branch_prefix: 'queue/',
  max_workers: 4,
  lock_stale_hours: 4,
  usage_pause_percent: 95,
  visual_output: true,
  foresight: 'off',
  foresight_max_rounds: 1,
  foresight_max_items: 1,
  foresight_max_percent: 3,
  foresight_areas: [],
  foresight_hours: '22:00-07:00',
  foresight_idle_minutes: 60,
  model_rules: DEFAULT_MODEL_RULES,
  models: { merge: 'opus', contract: 'opus', review: 'haiku' },
  master_context: '',
  worktree_links: [],
  venv: '.venv',
  check_env: {},
  import_checks: [],
  checks: { changed: [], full: [] },
  one_at_a_time: [],
  notes: [],
  helpers: [],
  safety_hooks: true,
  safety_allow: [],
}

// The settings /queue-options lists, in order, each with its one-line explanation.
export const SETTINGS = [
  ['max_workers', 'Workers running at once (1 to 20). Review swarms use the free slots.'],
  ['master_context', 'File or folder with the company, people, goals and roadmap the coordinator keeps in mind; workers get only the parts they need. Empty: offered after the first task; "none": not used.'],
  ['model_rules', 'Which model a worker gets: the first rule whose "when" fits the task; the last rule is "default".'],
  ['models.merge', 'Model for the merge agent.'],
  ['models.contract', 'Model that writes contracts, the specs for large projects.'],
  ['models.review', 'Model for review swarm reviewers: cheap and fast.'],
  ['branch_prefix', 'Prefix of every task branch, e.g. queue/ gives queue/<slug>.'],
  ['base_branch', 'Branch new task branches start from.'],
  ['checks.changed', "Checks run on a worker's changed files, each with file patterns and a command."],
  ['checks.full', 'The full test suite, run only with --full (once per merge round), in the background.'],
  ['check_env', 'Environment for every check; {worktree} and {root} are replaced, e.g. PYTHONPATH={worktree}/src.'],
  ['import_checks', 'Commands that print where the code under test is imported from; a path outside the worktree fails the check.'],
  ['worktree_links', 'Ignored folders linked (ignored files copied) from the main tree into each worktree, e.g. .venv, node_modules, .env.'],
  ['venv', 'Python virtualenv folder whose bin directory is put first on PATH for checks; "" for none.'],
  ['lock_stale_hours', 'A coordinator lock not refreshed for this many hours is ignored.'],
  ['usage_pause_percent', 'When the 5-hour or weekly usage limit reaches this percent, workers save their work and the queue pauses until the limit resets; 0 turns it off.'],
  ['visual_output', 'true: the coordinator shows its key messages as tables and box-drawing diagrams, and links screenshots workers already took when they help.'],
  ['foresight', 'Off by default. suggest ranks ideas only. build allows bounded local implementation. Legacy true means build.'],
  ['foresight_max_rounds', 'Maximum rounds per night.'],
  ['foresight_max_items', 'Maximum ideas or builds per night.'],
  ['foresight_max_percent', 'Stop starting work after this many weekly account percentage points tonight.'],
  ['foresight_areas', 'Allowed repository subfolders for builds. Empty allows the whole project.'],
  ['foresight_hours', 'When foresight may run, local time, e.g. 22:00-07:00; "" for any time the user is away.'],
  ['foresight_idle_minutes', 'Minutes since your last message to the coordinator before foresight may start.'],
  ['one_at_a_time', 'Kinds of task that never run two at once, e.g. "tasks that add a database migration".'],
  ['notes', 'Repo rules passed to every worker and merge agent, one string each.'],
  ['helpers', 'Other open sessions and what to send them: [{ "name": ..., "for": ... }].'],
  ['safety_hooks', 'Guard registered worker file tools and common Git commands. Per-task folders and optional push permission are separate. Shell writes are not sandboxed.'],
  ['safety_allow', 'Extra folders workers may write to with safety_hooks on (temp folders and .claude/queue/research/ always are).'],
]

export function configPath(root) {
  return path.join(queueDir(root), 'config.json')
}

export function readRaw(root) {
  const p = configPath(root)
  assertLocal(root, p)
  let text
  try {
    text = fs.readFileSync(p, 'utf8')
  } catch {
    throw new QueueError(`no ${p}: run /queue-init in this repository first`)
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ''))
  } catch (e) {
    throw new QueueError(`${p} is not valid JSON: ${e.message}`)
  }
}

// 0.1 configs had models.worker and models.small_task; they read as two rules.
function legacyRules(models) {
  if (!models || (models.worker === undefined && models.small_task === undefined)) return undefined
  return [
    { when: DEFAULT_MODEL_RULES[0].when, model: models.small_task ?? 'sonnet' },
    { when: 'default', model: models.worker ?? 'opus' },
  ]
}

export function loadConfig(root) {
  const raw = readRaw(root)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new QueueError('expected a config object')
  for (const [key] of SETTINGS) {
    const v = getPath(raw, key)
    if (v !== undefined && validate(key, v)) throw new QueueError(key + ': ' + validate(key, v))
  }
  return {
    ...DEFAULTS,
    ...raw,
    model_rules: raw.model_rules ?? legacyRules(raw.models) ?? DEFAULTS.model_rules,
    models: { ...DEFAULTS.models, ...(raw.models ?? {}) },
    checks: { ...DEFAULTS.checks, ...(raw.checks ?? {}) },
    check_env: { ...(raw.check_env ?? {}) },
  }
}

export function getPath(obj, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

function setPath(obj, key, value) {
  const parts = key.split('.')
  let o = obj
  for (const k of parts.slice(0, -1)) {
    if (o[k] == null || typeof o[k] !== 'object' || Array.isArray(o[k])) o[k] = {}
    o = o[k]
  }
  o[parts[parts.length - 1]] = value
}

const isStringList = v => Array.isArray(v) && v.every(x => typeof x === 'string')
const hasCommand = c => (typeof c?.run === 'string' ? c.run.trim() !== '' : isStringList(c?.run) && !!c.run[0]) &&
  (c.timeout_minutes === undefined || (Number.isFinite(c.timeout_minutes) && c.timeout_minutes > 0))
const isCommandList = v =>
  Array.isArray(v) && v.every(c => typeof c?.name === 'string' && hasCommand(c))

// Returns an error message, or '' when the value fits the key.
export function validate(key, value) {
  switch (key) {
    case 'max_workers':
      return Number.isInteger(value) && value >= 1 && value <= 20 ? '' : 'a whole number from 1 to 20'
    case 'usage_pause_percent':
      return typeof value === 'number' && value >= 0 && value <= 100 ? '' : 'a percent from 1 to 100, or 0 for off'
    case 'lock_stale_hours':
      return typeof value === 'number' && value > 0 ? '' : 'a number above 0'
    case 'branch_prefix':
      return typeof value === 'string' && /^[A-Za-z0-9._/-]+$/.test(value) && !value.startsWith('/') && !value.startsWith('-') && !value.includes('..')
        ? ''
        : 'a branch name prefix such as queue/ (letters, digits, . _ - /)'
    case 'base_branch':
      return typeof value === 'string' && value.trim() !== '' && !/\s/.test(value) && !value.startsWith('-') ? '' : 'a branch name'
    case 'models.merge':
    case 'models.contract':
    case 'models.review':
      return typeof value === 'string' && value.trim() !== '' ? '' : 'a model name such as opus or sonnet'
    case 'models.worker':
    case 'models.small_task':
      return 'no such setting any more: worker models are model_rules, a list of { "when", "model" } with "default" last'
    case 'model_rules':
      return Array.isArray(value) &&
        value.length > 0 &&
        value.every(r => typeof r?.when === 'string' && typeof r?.model === 'string' && r.model.trim() !== '') &&
        value[value.length - 1].when === 'default'
        ? ''
        : 'a list of { "when": <kind of task>, "model": <model> }, the last with "when": "default"'
    case 'foresight':
      return [true, false, 'off', 'suggest', 'build'].includes(value) ? '' : 'off, suggest or build'
    case 'foresight_max_rounds':
    case 'foresight_max_items':
      return Number.isInteger(value) && value >= 1 && value <= 20 ? '' : 'a whole number from 1 to 20'
    case 'foresight_max_percent':
      return Number.isFinite(value) && value > 0 && value <= 100 ? '' : 'a positive percent up to 100'
    case 'foresight_areas':
      return isStringList(value) && value.every(p => p && !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..')) ? '' : 'relative project folders'
    case 'foresight_hours':
      return typeof value === 'string' && validHours(value) ? '' : 'hours as HH:MM-HH:MM, e.g. 22:00-07:00, or "" for any time'
    case 'foresight_idle_minutes':
      return Number.isInteger(value) && value >= 5 ? '' : 'a whole number of minutes, 5 or more'
    case 'master_context':
      return typeof value === 'string' ? '' : 'a path to a file or folder, "none", or "" to be asked at start'
    case 'venv':
      return typeof value === 'string' ? '' : 'a folder name, or "" for none'
    case 'check_env':
      return value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.values(value).every(v => typeof v === 'string')
        ? ''
        : 'an object of variable names and string values, e.g. { "PYTHONPATH": "{worktree}/src" }'
    case 'import_checks':
      return isCommandList(value) ? '' : 'a list of { name, run, cwd? } commands that each print a path'
    case 'worktree_links':
    case 'one_at_a_time':
    case 'notes':
    case 'safety_allow':
      return isStringList(value) ? '' : 'a list of strings'
    case 'safety_hooks':
    case 'visual_output':
      return typeof value === 'boolean' ? '' : 'true or false'
    case 'checks.changed':
      return Array.isArray(value) && value.every(checkShape) ? '' : 'a list of { name, when, run } checks'
    case 'checks.full':
      return isCommandList(value) ? '' : 'a list of { name, run } commands'
    case 'helpers':
      return Array.isArray(value) && value.every(h => typeof h?.name === 'string' && typeof h?.for === 'string')
        ? ''
        : 'a list of { "name": ..., "for": ... }'
    default:
      return `unknown setting; known: ${SETTINGS.map(s => s[0]).join(', ')}`
  }
}

function checkShape(c) {
  return typeof c?.name === 'string' && hasCommand(c) && isStringList(c?.when)
}

// The value as typed: JSON when it parses, else the plain string.
export function parseValue(text) {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function setSetting(root, key, value) {
  const problem = validate(key, value)
  if (problem) throw new QueueError(`${key}: expected ${problem}`)
  if (key === 'master_context' && value !== '' && value !== 'none' && !fs.existsSync(path.resolve(root, value))) {
    throw new QueueError(`master_context: no file or folder at ${path.resolve(root, value)}`)
  }
  const raw = readRaw(root)
  setPath(raw, key, value)
  saveJson(configPath(root), raw)
  return raw
}

export function describe(root) {
  const cfg = loadConfig(root)
  const lines = []
  for (const [key, why] of SETTINGS) {
    const v = getPath(cfg, key)
    let shown
    if (key === 'checks.changed' || key === 'checks.full' || key === 'import_checks') {
      shown = v.length === 0 ? '(none)' : v.map(c => c.name).join(', ')
    } else if (key === 'helpers') {
      shown = v.length === 0 ? '(none)' : v.map(h => `${h.name} (${h.for})`).join('; ')
    } else if (key === 'model_rules') {
      shown = v.map(r => `${r.model} for ${r.when === 'default' ? 'everything else' : r.when}`).join('; ')
    } else if (key === 'check_env') {
      const entries = Object.entries(v)
      shown = entries.length === 0 ? '(none)' : entries.map(([k]) => `${k}=<masked>`).join(', ')
    } else if (key === 'master_context') {
      shown = v === '' ? '(not set: the coordinator asks after the first task)' : v === 'none' ? 'none (not used)' : v
    } else if (key === 'foresight') {
      shown = v === true ? 'true (experimental)' : String(v)
    } else if (key === 'usage_pause_percent') {
      shown = v === 0 ? '0 (off)' : `${v}%`
    } else if (Array.isArray(v)) {
      shown = v.length === 0 ? '(none)' : v.join(', ')
    } else {
      shown = JSON.stringify(v)
    }
    lines.push(`${key} = ${shown}`)
    lines.push(`    ${why}`)
  }
  return lines.join('\n')
}
