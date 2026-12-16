// Foresight (experimental, off by default): open-ended work the coordinator starts on its own
// when the queue is on but quiet - in the foresight hours, with the user away, no contract
// running, the queue mostly free and the machine not busy. `foresight check` says whether it
// may start a round now and how much usage the night may spend.
//
// The usage reading comes from .claude/queue/.usage, which the pane writes every minute. The
// budget keeps a reserve under usage_pause_percent for the user's own day, spreads what is
// left of the weekly window over the nights until it resets, and lets a night spend all of it
// when the reset is less than a day away (unused usage is lost at the reset).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadConfig } from './config.mjs'
import { readQueue } from './queuefile.mjs'
import { queueDir } from './repo.mjs'

const HOUR = 3_600_000
const DAY = 24 * HOUR
// Weekly percent kept back for the user's daytime work, under usage_pause_percent.
const RESERVE = 10
// The 5-hour window may not go above usage_pause_percent minus this.
const FIVE_HOUR_MARGIN = 15
const CPU_BUSY = 70
const MEM_FREE_MIN = 15

export function foresightDir(root) {
  return path.join(queueDir(root), 'foresight')
}

// "22:00-07:00" -> whether t (a Date) is inside, across midnight too. "" is always inside.
export function inHours(spec, t) {
  if (!spec) return true
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(spec.trim())
  if (!m) return false
  const from = Number(m[1]) * 60 + Number(m[2])
  const to = Number(m[3]) * 60 + Number(m[4])
  const now = t.getHours() * 60 + t.getMinutes()
  return from <= to ? now >= from && now < to : now >= from || now < to
}

// Minutes from t until the hours end, or Infinity for "".
export function minutesLeft(spec, t) {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec((spec ?? '').trim())
  if (!m) return Infinity
  const to = Number(m[3]) * 60 + Number(m[4])
  const now = t.getHours() * 60 + t.getMinutes()
  return (to - now + 1440) % 1440
}

export function validHours(spec) {
  if (spec === '') return true
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(spec).trim())
  return !!m && Number(m[1]) < 24 && Number(m[3]) < 24 && Number(m[2]) < 60 && Number(m[4]) < 60
}

// The usage budget for tonight from the pane's reading. startWeekly is the weekly percent at
// tonight's first round: tonight's share is set from it, and what was used since is spent.
export function budget({ limits, pauseAt, nowMs, startWeekly }) {
  const ceiling = (pauseAt > 0 ? pauseAt : 100) - RESERVE
  const week = limits.find(l => l.kind === 'seven_day')
  const five = limits.find(l => l.kind === 'five_hour')
  const lines = []
  if (five && five.percentUsed >= ceiling + RESERVE - FIVE_HOUR_MARGIN && !(Date.parse(five.resetsAt) <= nowMs)) {
    return { level: 'none', share: 0, why: `the 5-hour window is at ${five.percentUsed}%`, lines }
  }
  if (!week) {
    return { level: 'normal', share: NaN, why: 'no weekly reading; spend as on a normal night', lines }
  }
  const resetMs = Date.parse(week.resetsAt)
  const untilReset = Number.isNaN(resetMs) ? 7 * DAY : Math.max(0, resetMs - nowMs)
  const start = typeof startWeekly === 'number' ? Math.min(startWeekly, week.percentUsed) : week.percentUsed
  const spentTonight = week.percentUsed - start
  const spare = Math.max(0, ceiling - start)
  // Nights left until the reset, this one included. Under a day left: spend it all.
  const nights = untilReset < DAY ? 1 : Math.ceil(untilReset / DAY)
  const share = Math.max(0, Math.min(spare / nights - spentTonight, ceiling - week.percentUsed))
  const level = share >= 8 ? 'roomy' : share >= 3 ? 'normal' : share >= 1 ? 'tight' : 'none'
  lines.push(
    `weekly ${week.percentUsed}% used, resets in ${Math.round(untilReset / HOUR)}h; ${spare.toFixed(1)}% spare above the ${RESERVE}% reserve at tonight's start; tonight's share ${(spare / nights).toFixed(1)}%, ${spentTonight.toFixed(1)}% spent, ${share.toFixed(1)}% left`,
  )
  if (five) lines.push(`5-hour ${five.percentUsed}%`)
  return { level, share, why: level === 'none' ? 'tonight\'s share of the weekly usage is spent' : '', lines }
}

// Busy CPU percent over a short sample.
function cpuBusy(ms = 500) {
  const take = () => os.cpus().reduce((a, c) => {
    const t = c.times
    a.idle += t.idle
    a.total += t.user + t.nice + t.sys + t.idle + t.irq
    return a
  }, { idle: 0, total: 0 })
  const a = take()
  const until = Date.now() + ms
  while (Date.now() < until) {} // a short busy wait keeps the script synchronous
  const b = take()
  const total = b.total - a.total
  return total > 0 ? Math.round(100 * (1 - (b.idle - a.idle) / total)) : 0
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function lastPrompt(root) {
  const q = queueDir(root)
  for (const f of ['.last-prompt', '.runner-session']) {
    try {
      const text = fs.readFileSync(path.join(q, f), 'utf8').trim()
      const t = Date.parse(text)
      if (f === '.last-prompt' && !Number.isNaN(t)) return t
      if (f === '.runner-session') return fs.statSync(path.join(q, f)).mtimeMs
    } catch {}
  }
  return 0
}

function runningContract(root) {
  const dir = path.join(queueDir(root), 'contracts')
  try {
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
      if (/^Status:\s*running\b/im.test(fs.readFileSync(path.join(dir, f), 'utf8'))) return f.replace(/\.md$/, '')
    }
  } catch {}
  return ''
}

// The night a reading belongs to: the date the foresight hours started.
function nightOf(t, spec) {
  const d = new Date(t)
  const m = /^(\d{1,2}):(\d{2})/.exec(spec ?? '')
  if (m && d.getHours() * 60 + d.getMinutes() < Number(m[1]) * 60 + Number(m[2])) d.setDate(d.getDate() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function check(root, { nowMs = Date.now(), cpu = cpuBusy, memFree = () => (100 * os.freemem()) / os.totalmem() } = {}) {
  const cfg = loadConfig(root)
  const t = new Date(nowMs)
  const wait = []
  if (!cfg.foresight) wait.push('foresight is off (foresight in /queue-options)')
  if (!inHours(cfg.foresight_hours, t)) wait.push(`outside the foresight hours (${cfg.foresight_hours})`)
  const idle = Math.floor((nowMs - lastPrompt(root)) / 60000)
  if (idle < cfg.foresight_idle_minutes) wait.push(`the user wrote ${idle} minutes ago (waits ${cfg.foresight_idle_minutes})`)
  const contract = runningContract(root)
  if (contract) wait.push(`contract ${contract} is running`)
  const tasks = readQueue(root)
  const waiting = tasks.filter(x => x.tag === '').length
  if (waiting > 0) wait.push(`${waiting} task${waiting === 1 ? '' : 's'} of the user's wait${waiting === 1 ? 's' : ''}`)
  const running = tasks.filter(x => x.tag === 'running').length
  const free = cfg.max_workers - running
  if (running > cfg.max_workers / 2) wait.push(`${running} of ${cfg.max_workers} slots are busy`)
  if (fs.existsSync(path.join(queueDir(root), '.limit-pause')) && fs.readFileSync(path.join(queueDir(root), '.limit-pause'), 'utf8').trim() !== '') {
    wait.push('the queue is paused for the usage limit')
  }
  const busy = cpu()
  const mem = Math.round(memFree())
  if (busy > CPU_BUSY) wait.push(`the machine is busy (CPU ${busy}%)`)
  if (mem < MEM_FREE_MIN) wait.push(`memory is low (${mem}% free)`)

  // Tonight's spend: from the weekly reading at tonight's first check.
  const usage = readJson(path.join(queueDir(root), '.usage'))
  const limits = Array.isArray(usage?.rateLimits) ? usage.rateLimits : []
  const week = limits.find(l => l.kind === 'seven_day')
  const night = nightOf(nowMs, cfg.foresight_hours)
  const stateFile = path.join(foresightDir(root), 'state.json')
  let state = readJson(stateFile)
  if (state?.night !== night && wait.length === 0) {
    state = { night, started: t.toISOString(), start_weekly: week?.percentUsed ?? null }
    fs.mkdirSync(foresightDir(root), { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n')
  }
  const startWeekly = state?.night === night && typeof state.start_weekly === 'number' ? state.start_weekly : undefined
  const b = budget({ limits, pauseAt: cfg.usage_pause_percent, nowMs, startWeekly })
  if (b.level === 'none') wait.push(b.why)
  const stale = usage?.at ? Math.round((nowMs - Date.parse(usage.at)) / 60000) : null

  const lines = []
  lines.push(wait.length === 0 ? `READY night ${night}, ${free} free slot${free === 1 ? '' : 's'}, ${Number.isFinite(minutesLeft(cfg.foresight_hours, t)) ? `${minutesLeft(cfg.foresight_hours, t)} minutes of foresight hours left` : 'no end to the hours'}` : `WAIT ${wait.join('; ')}`)
  lines.push(`BUDGET ${b.level}${b.why && b.level !== 'none' ? ` (${b.why})` : ''}`)
  for (const l of b.lines) lines.push(`  ${l}`)
  if (stale === null) lines.push('  no usage reading yet (the pane writes .usage while it runs)')
  else if (stale > 10) lines.push(`  usage reading is ${stale} minutes old`)
  lines.push(`MACHINE CPU ${busy}%, memory ${mem}% free`)
  return { lines, code: wait.length === 0 ? 0 : 3 }
}

// The UserPromptSubmit hook in the coordinator's session: the user is here. The pane's own
// prompts start with [task-queue] and do not count.
export function notePrompt(root, prompt) {
  if (typeof prompt === 'string' && prompt.trimStart().startsWith('[task-queue]')) return
  fs.writeFileSync(path.join(queueDir(root), '.last-prompt'), new Date().toISOString() + '\n')
}
