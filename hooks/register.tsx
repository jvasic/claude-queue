import type { AgentInfo, EngineInterface, Register, SessionRateLimit, Timer, ToolCallInput } from 'claude-code'

import type { LimitPause, PeerSession, QueueTask, ToolSeen } from '../types'

// Live pane for the coordinator session. It wakes only when this session's own
// `queue.mjs lock acquire` succeeds (or, after a restart or reload, when the lock's marker
// names this session), then reads .claude/queue/queue.md and config.json every few seconds,
// refreshes the lock every minute, lists this session's background agents (the workers),
// remembers each worker's last tool call, and lists the user's other sessions as ListAgents
// shows them. In every other session it does nothing but register /queue-panel.
//
// It also watches the account's usage limits (the 5-hour and weekly windows). When one reaches
// usage_pause_percent it writes .claude/queue/.limit-pause, refuses new agents, and asks the
// coordinator to pause the queue; once that window has reset it removes the file and asks the
// coordinator to resume. Every minute it writes the reading to .claude/queue/.usage, for the
// script's foresight budget.
//
// Foresight (experimental, off by default): when the queue is quiet in the foresight hours and
// the user has been away long enough, it asks the coordinator, at most every half hour, to run
// `queue.mjs foresight check` and start a foresight round if that says READY.

const PANE = 'queue'
const DIR = ['.claude', 'queue']
const ENDED = ['completed', 'failed', 'killed']
// The tool a background agent delivers its final report with.
const HANDBACK = 'SubagentHandback'
const TICK_MS = 3000
const LOCK_EVERY = 20 // ticks: the lock is refreshed every minute

const isActive = { plugin: 'task-queue', key: 'isActive' } as const
const tasks = { plugin: 'task-queue', key: 'tasks' } as const
const maxWorkers = { plugin: 'task-queue', key: 'maxWorkers' } as const
const lastTool = { plugin: 'task-queue', key: 'lastTool' } as const
const firstSeen = { plugin: 'task-queue', key: 'firstSeen' } as const
const now = { plugin: 'task-queue', key: 'now' } as const
const nickname = { plugin: 'task-queue', key: 'nickname' } as const
const sessions = { plugin: 'task-queue', key: 'sessions' } as const
const queueError = { plugin: 'task-queue', key: 'queueError' } as const
const limitPause = { plugin: 'task-queue', key: 'limitPause' } as const

// usage_pause_percent from config.json, reread each refresh; 0 turns the pause off.
const DEFAULT_PAUSE_AT = 95
let pauseAt = DEFAULT_PAUSE_AT
// A window's reset time is when it starts over; the resume waits a minute past it, so the
// first request after it meets the new window.
const RESUME_GRACE_MS = 60_000
// One pause or resume at a time: the timer and session.measure can see the same reading.
let switching = false

// The last usage reading, written to .usage with each lock refresh.
let lastLimits: readonly SessionRateLimit[] = []
let sampledAt = 0
let activeLease = ''

// Foresight settings from config.json, reread each refresh.
let foresightOn = false
let foresightHours = '22:00-07:00'
let foresightIdleMinutes = 60
const NUDGE_EVERY_MS = 30 * 60_000
let lastNudge = 0

// ListAgents is asked every SESSION_EVERY refreshes, not every refresh.
const SESSION_EVERY = 20
let ticks = 0
let timer: Timer | undefined

// The rows the last drawing needed, and the rows last asked of the pane. The timer asks
// the pane for a new height when they differ, so the inline pane grows and shrinks with
// its tallest column instead of staying at a third of the screen.
const MIN_ROWS = 4
let wantedRows = 0
let askedRows = 0

const NICKNAMES = [
  'Otter', 'Falcon', 'Maple', 'Comet', 'Badger', 'Juniper', 'Pebble', 'Heron', 'Cobalt',
  'Lynx', 'Saffron', 'Quartz', 'Willow', 'Kestrel', 'Ember', 'Fjord', 'Marten', 'Basil',
  // Liminal and threshold
  'Limen', 'Meridian', 'Vesper', 'Equinox', 'Solstice', 'Nadir', 'Zenith', 'Verge', 'Crux', 'Apogee',
  // Cognitive and mental
  'Noesis', 'Praxis', 'Logos', 'Ethos', 'Aether', 'Gnosis', 'Qualia', 'Telos', 'Axiom', 'Kairos',
  // Light, optics, acoustics
  'Prism', 'Echo', 'Resonance', 'Lumen', 'Parallax', 'Aperture', 'Spectrum', 'Caustic', 'Cadence', 'Pulse',
  // Topology and knots
  'Torus', 'Vertex', 'Cusp', 'Mobius', 'Vector', 'Tensor', 'Splice', 'Lattice', 'Helix', 'Simplex',
  // Mythic and archetypal
  'Aegis', 'Oracle', 'Chimera', 'Janus', 'Cipher', 'Siren', 'Titan', 'Zephyr', 'Golem', 'Muses',
]

// `lock acquire` or `lock release` in any spelling (the script by path, or a `Q` shell function);
// the script's own ACQUIRED / RELEASED in the result confirms it.
const LOCK_CALL = /\block\s+(acquire|release)\b/

export function parseQueue(text: string): QueueTask[] {
  const found: QueueTask[] = []
  let block: string[] = []
  const flush = (): void => {
    const lines = block.map(l => l.trim()).filter(l => l !== '')
    block = []
    const head = lines.find(l => !l.startsWith('>'))
    if (head === undefined) return
    const m = /^\[([a-z ]+)\]\s*(.*)$/i.exec(head)
    const task: QueueTask = { title: m?.[2] ?? head, tag: m?.[1]?.toLowerCase() ?? '' }
    let openQuestion: string | undefined
    for (const line of lines.slice(lines.indexOf(head) + 1)) {
      const note = /^>\s*([a-z-]+):\s*(.*)$/i.exec(line)
      if (!note) break
      const key = note[1]?.toLowerCase()
      const value = note[2]?.trim()
      if (key === 'id') task.id ??= value
      if (key === 'reason' || key === 'wait') task.reason ??= value
      if (key === 'foresight') task.foresight ??= value
      if (key === 'accepted') task.accepted = value === 'yes'
      if (key === 'branch') task.branch ??= value
      if (key === 'agent') task.agent ??= value
      if (key === 'merged') task.merged ??= value
      if (key === 'question') openQuestion = value
      if (key === 'answer') openQuestion = undefined
    }
    if (openQuestion) task.question = openQuestion
    // Older queues keep coordinator notes inline.
    if (task.tag !== 'notes') found.push(task)
  }
  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() === '# Task queue') lines.shift()
  for (const line of lines) {
    if (line.trim() === '---') flush()
    else block.push(line)
  }
  flush()
  return found
}

const WINDOW_NAMES: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly' }

export function windowName(kind: string): string {
  return WINDOW_NAMES[kind] ?? kind
}

const resetTime = (l: SessionRateLimit): number => (l.resetsAt === undefined ? NaN : Date.parse(l.resetsAt))

// The pause the readings call for, or undefined. A window counts when it is at or past the
// threshold and its reading is current: a reading whose reset time has passed was taken before
// that reset, so it says nothing about the window now. With several windows over, the pause
// lasts until the last of them resets; a window with no reset time keeps it until it is lifted.
export function overLimit(
  limits: readonly SessionRateLimit[],
  threshold: number,
  nowMs: number,
): LimitPause | undefined {
  if (!(threshold > 0)) return undefined
  const over = limits.filter(l => l.percentUsed >= threshold && !(resetTime(l) <= nowMs))
  if (over.length === 0) return undefined
  const since = new Date(nowMs).toISOString()
  const open = over.find(l => Number.isNaN(resetTime(l)))
  if (open) return { kind: open.kind, percent: open.percentUsed, since }
  const last = over.reduce((a, b) => (resetTime(b) > resetTime(a) ? b : a))
  return { kind: last.kind, percent: last.percentUsed, resetsAt: last.resetsAt, since }
}

// Whether the pause's window reset a minute ago or more.
export function resumeDue(pause: LimitPause, nowMs: number): boolean {
  if (pause.resetsAt === undefined) return false
  const t = Date.parse(pause.resetsAt)
  return !Number.isNaN(t) && nowMs >= t + RESUME_GRACE_MS
}

export function pausePrompt(pause: LimitPause, threshold: number): string {
  const until = pause.resetsAt
    ? `It resets at ${pause.resetsAt}; the queue resumes by itself after that.`
    : 'The reading gave no reset time, so the queue stays paused until the user lifts it.'
  return [
    `[task-queue] Usage limit: the ${windowName(pause.kind)} window is at ${pause.percent}% (the queue pauses at ${threshold}%).`,
    until,
    'Pause the queue now, as the "Usage limit pause" section of the queue-start skill says: no new workers or merge agents, running workers save a WIP commit and stop, their tasks are tagged [paused]. Keep the lock.',
  ].join(' ')
}

// Whether local time t is inside "HH:MM-HH:MM" (across midnight too); "" is always inside.
export function inHours(spec: string, t: Date): boolean {
  if (spec === '') return true
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(spec.trim())
  if (!m) return false
  const from = Number(m[1]) * 60 + Number(m[2])
  const to = Number(m[3]) * 60 + Number(m[4])
  const now = t.getHours() * 60 + t.getMinutes()
  return from <= to ? now >= from && now < to : now >= from || now < to
}

// The queue is quiet: none of the user's tasks waits and at most half the slots are busy.
export function queueQuiet(list: readonly QueueTask[], max: number): boolean {
  if (list.some(t => t.tag === '' || t.question)) return false
  return list.filter(t => t.tag === 'running').length <= max / 2
}

export const FORESIGHT_PROMPT =
  '[task-queue] Foresight: the queue is quiet and the user is away. Run `queue.mjs foresight check`; if it prints READY, start a foresight round as the "Foresight" section of the queue-start skill says, within its BUDGET. If it prints WAIT, do nothing and answer in one line.'

export const RESUME_PROMPT =
  '[task-queue] The usage limit has reset. Resume the queue, as the "Usage limit pause" section of the queue-start skill says: [paused] tasks first, then the waiting ones, within max_workers.'

function describeCall(e: ToolCallInput): string {
  const short = (s: string): string => (s.length > 90 ? s.slice(0, 89) + '...' : s)
  const base = (p: string): string => p.split(/[\\/]/).pop() ?? p
  if (e.tool === 'Bash') return 'Bash ' + short(e.description ?? e.command)
  if (e.tool === 'PowerShell') return 'PowerShell ' + short(e.description ?? e.command)
  if (e.tool === 'Read' || e.tool === 'Edit' || e.tool === 'Write') return `${e.tool} ${base(e.file_path)}`
  if (e.tool === 'Grep' || e.tool === 'Glob') return `${e.tool} ${short(e.pattern)}`
  return e.tool
}

// Paths are built here, as the module has no Node `path`. The separator follows the root's.
function joinPath(dir: string, ...parts: string[]): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  return [dir.replace(/[\\/]+$/, ''), ...parts].join(sep)
}

function parentPath(dir: string): string | undefined {
  const trimmed = dir.replace(/[\\/]+$/, '')
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (i < 0) return undefined
  const up = trimmed.slice(0, i)
  if (up === '') return '/'
  return /^[A-Za-z]:$/.test(up) ? up + '\\' : up
}

// The .claude/queue/ folder, found from the session's project root, never from the current
// working directory: a shell `cd` moves the session's cwd, and relative reads then miss. A
// session started in a subfolder of the repository finds it in the nearest parent that has
// one. Undefined when no folder up to the file system's root has one.
export async function findQueueDir(
  root: string,
  exists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  let dir: string | undefined = root
  while (dir !== undefined) {
    const candidate = joinPath(dir, ...DIR)
    if (await exists(joinPath(candidate, 'config.json'))) return candidate
    const up = parentPath(dir)
    dir = up === dir ? undefined : up
  }
  return undefined
}

async function queueFile($: EngineInterface, name: string): Promise<string> {
  const root = await $.session.root()
  const dir = (await findQueueDir(root, p => $.fs.exists(p))) ?? joinPath(root, ...DIR)
  return joinPath(dir, name)
}

// Whether the lock's marker names this session.
async function holdsLock($: EngineInterface): Promise<boolean> {
  try {
    const marker = (await $.fs.read(await queueFile($, '.runner-session'))).trim()
    const lease = (await $.fs.read(await queueFile($, '.running'))).trim()
    return marker !== '' && marker === (await $.session.id()) && /^[0-9a-f-]{36}$/.test(lease) &&
      (!activeLease || activeLease === lease)
  } catch {
    return false
  }
}

async function refresh($: EngineInterface): Promise<void> {
  if ((await $.state.get(isActive)).value !== true) return
  if (!(await holdsLock($))) {
    deactivate()
    await $.state.set(isActive, false)
    await $.state.set(queueError, 'Coordinator ownership changed. Read only.')
    return
  }
  const queuePath = await queueFile($, 'queue.md')
  try {
    const text = await $.fs.read(queuePath)
    await $.state.set(tasks, parseQueue(text))
    await $.state.set(queueError, '')
  } catch (err) {
    // The list stays on screen, but the pane says it no longer follows the file.
    const missing = !(await $.fs.exists(queuePath).catch(() => false))
    const why = missing
      ? `queue file not found at ${queuePath}`
      : `could not read ${queuePath}: ${err instanceof Error ? err.message : String(err)}`
    await $.state.set(queueError, why)
  }
  try {
    const cfg = JSON.parse(await $.fs.read(await queueFile($, 'config.json'))) as {
      max_workers?: number
      usage_pause_percent?: number
      foresight?: boolean | string
      foresight_hours?: string
      foresight_idle_minutes?: number
    }
    if (typeof cfg.max_workers === 'number') await $.state.set(maxWorkers, cfg.max_workers)
    pauseAt = typeof cfg.usage_pause_percent === 'number' ? cfg.usage_pause_percent : DEFAULT_PAUSE_AT
    foresightOn = cfg.foresight === true || cfg.foresight === 'suggest' || cfg.foresight === 'build'
    foresightHours = typeof cfg.foresight_hours === 'string' ? cfg.foresight_hours : '22:00-07:00'
    foresightIdleMinutes = typeof cfg.foresight_idle_minutes === 'number' ? cfg.foresight_idle_minutes : 60
  } catch {
    foresightOn = false
  }
  const t = await $.clock.now()
  const agents = await $.agent.list()
  const seen: Record<string, number> = { ...((await $.state.get(firstSeen)).value ?? {}) }
  const live = new Set(agents.filter(a => !ENDED.includes(a.status)).map(a => a.id))
  for (const id of Object.keys(seen)) if (!live.has(id)) delete seen[id]
  const tools = { ...((await $.state.get(lastTool)).value ?? {}) }
  const expired = Object.keys(tools).filter(id => !live.has(id))
  if (expired.length) {
    for (const id of expired) delete tools[id]
    await $.state.set(lastTool, tools)
  }
  for (const a of agents) if (live.has(a.id) && seen[a.id] === undefined) seen[a.id] = t
  await $.state.set(firstSeen, seen)
  await $.state.set(now, t)
  try {
    lastLimits = (await $.session.usage()).rateLimits
    if (lastLimits.length) sampledAt = t
    await checkUsage($, lastLimits)
  } catch {
    // No reading this time: the next refresh or measurement tries again.
  }
  if (ticks % LOCK_EVERY === 0) {
    await refreshLock($)
    if (sampledAt === t) await writeUsage($, t)
    await nudgeForesight($, t)
  }
  if (ticks++ % SESSION_EVERY === 0) await refreshSessions($, agents)
  await fitHeight($)
}

async function readPause($: EngineInterface): Promise<LimitPause | null> {
  try {
    const p = JSON.parse(await $.fs.read(await queueFile($, '.limit-pause'))) as LimitPause
    return typeof p?.kind === 'string' ? p : null
  } catch {
    return null
  }
}

// The file is the record: the pane follows it, so `limit clear` and a new coordinator see the
// same pause. Only the coordinator's pane pauses or resumes the queue.
async function checkUsage($: EngineInterface, limits: readonly SessionRateLimit[]): Promise<void> {
  if ((await $.state.get(isActive)).value !== true || switching) return
  switching = true
  try {
    const t = await $.clock.now()
    if (!(await holdsLock($)) || !limits.length) return
    const current = await readPause($)
    if (current !== null) {
      const pending = overLimit(limits, pauseAt, t)
      if (pending && resumeDue(current, t)) {
        await $.fs.write(await queueFile($, '.limit-pause'), JSON.stringify(pending) + '\n')
        await $.state.set(limitPause, pending)
        return
      }
      if (resumeDue(current, t)) {
        // Resume only once the pause is cleared (an empty file reads as none): a pause left
        // behind would resume the queue again at every refresh.
        const file = await queueFile($, '.limit-pause')
        const cleared = await $.fs.write(file, '').then(() => true, () => false)
        if (!cleared) {
          await $.state.set(limitPause, current)
          return
        }
        try {
          await $.fs.remove(file)
        } catch {
          // The empty file already reads as no pause.
        }
        await $.state.set(limitPause, null)
        $.ui.toast('Usage limit reset: the queue resumes.')
        void $.prompt.submit({ text: RESUME_PROMPT }).catch(() => {})
      } else {
        await $.state.set(limitPause, current)
      }
      return
    }
    const pause = overLimit(limits, pauseAt, t)
    if (pause === undefined) {
      await $.state.set(limitPause, null)
      return
    }
    await $.fs.write(await queueFile($, '.limit-pause'), JSON.stringify(pause) + '\n')
    await $.state.set(limitPause, pause)
    $.ui.toast(`Usage limit: ${windowName(pause.kind)} window at ${pause.percent}%. Pausing the queue.`)
    // Into the running turn if there is one, so no new worker starts in the meantime.
    void $.prompt.submit({ text: pausePrompt(pause, pauseAt), wait: false }).catch(() => {})
  } finally {
    switching = false
  }
}

async function writeUsage($: EngineInterface, t: number): Promise<void> {
  if ((await $.state.get(isActive)).value !== true || lastLimits.length === 0 || !t) return
  try {
    await $.fs.write(await queueFile($, '.usage'), JSON.stringify({ at: new Date(t).toISOString(), rateLimits: lastLimits }) + '\n')
  } catch {
    // The script then reports no usage reading.
  }
}

// When the user last wrote to the coordinator; the hook writes it. Without one, the time
// the pane started counts.
async function lastPromptAt($: EngineInterface, fallback: number): Promise<number> {
  try {
    const t = Date.parse((await $.fs.read(await queueFile($, '.last-prompt'))).trim())
    return Number.isNaN(t) ? fallback : Math.max(t, fallback)
  } catch {
    return fallback
  }
}

let activeSince = 0

async function nudgeForesight($: EngineInterface, t: number): Promise<void> {
  if (!foresightOn || (await $.state.get(isActive)).value !== true) return
  if ((await $.state.get(limitPause)).value) return
  if (t - lastNudge < NUDGE_EVERY_MS) return
  if (!inHours(foresightHours, new Date(t))) return
  if (t - (await lastPromptAt($, activeSince)) < foresightIdleMinutes * 60_000) return
  const list = (await $.state.get(tasks)).value ?? []
  const max = (await $.state.get(maxWorkers)).value ?? 4
  if (!queueQuiet(list, max) || (await $.state.get(queueError)).value || !sampledAt || t - sampledAt > 600000) return
  lastNudge = t
  // Waits for the coordinator to be idle, so it never cuts into a turn.
  void $.prompt.submit({ text: FORESIGHT_PROMPT }).catch(() => {})
}

// Keeps the lock fresh while this session holds it. If the marker names another session, a
// new coordinator took over (this one's lock went stale): stop.
async function refreshLock($: EngineInterface): Promise<void> {
  if (!(await holdsLock($))) {
    deactivate()
    await $.state.set(isActive, false)
    return
  }
  await $.fs.write(await queueFile($, '.heartbeat-' + activeLease), new Date(await $.clock.now()).toISOString() + '\n')
}

// Other sessions, from the ListAgents tool: every row except this session's own agents,
// which the pane shows as workers.
// Reads the text listing ListAgents prints, one line per session under a "<Kind> (<n>):"
// header:  "  MAIN CHAT [c315e2]  ·  interactive  ·  idle  ·  started 6h ago".
// The structured sections can hold fewer rows than the listing, so they are only a fallback.
export function parseListing(text: string): PeerSession[] {
  const found: PeerSession[] = []
  let kind = ''
  for (const line of text.split(/\r?\n/)) {
    const header = /^(\S.*?)\s*\(\d+\):\s*$/.exec(line)
    if (header) {
      kind = header[1] ?? ''
      continue
    }
    const row = /^\s+(.+?)\s+\[[0-9a-z]+\]\s*(.*)$/i.exec(line)
    if (!row || kind === '') continue
    const fields = (row[2] ?? '').split('·').map(f => f.trim()).filter(f => f !== '')
    found.push({ name: row[1] ?? '', status: fields[1] ?? fields[0] ?? '', kind })
  }
  return found
}

// Other sessions, from the ListAgents tool: every entry except this session's own agents,
// which the pane shows as workers.
async function refreshSessions($: EngineInterface, agents: AgentInfo[]): Promise<void> {
  try {
    const r = await $.tool.call({ tool: 'ListAgents' })
    const own = new Set(agents.flatMap(a => [a.id, a.name ?? '']).filter(x => x !== ''))
    const result = r.result as
      | {
          listing?: string
          sections?: { kind: string; rows: { name?: string; id?: string; status?: string }[] }[]
        }
      | undefined
    let found = parseListing(result?.listing ?? '')
    if (found.length === 0) {
      for (const section of result?.sections ?? []) {
        for (const row of section.rows) {
          const name = row.name ?? row.id ?? ''
          if (name !== '') found.push({ name, status: row.status ?? '', kind: section.kind })
        }
      }
    }
    found = found.filter(p => !own.has(p.name))
    await $.state.set(sessions, found)
  } catch {
    // ListAgents unavailable or refused: keep the last list.
  }
}

// Names the session "Queue Coordinator <nickname>" with the built-in /rename. The nickname is
// kept for the session, so a second start keeps the same name.
async function rename($: EngineInterface): Promise<void> {
  let name = (await $.state.get(nickname)).value
  if (name === undefined) {
    name = NICKNAMES[Math.floor(Math.random() * NICKNAMES.length)] ?? 'Otter'
    await $.state.set(nickname, name)
  }
  try {
    await $.command.run({ command: 'rename', args: `Queue Coordinator ${name}` })
  } catch {
    // No /rename in this build, or the run was refused: keep the session's name.
  }
}

async function recordTool($: EngineInterface, agentId: string, text: string): Promise<void> {
  if ((await $.state.get(isActive)).value !== true) return
  const seen: ToolSeen = { text, at: await $.clock.now() }
  const all = (await $.state.get(lastTool)).value ?? {}
  await $.state.set(lastTool, { ...all, [agentId]: seen })
}

function deactivate(): void {
  timer?.cancel()
  timer = undefined
  activeLease = ''
  sampledAt = 0
  lastLimits = []
}

async function activate($: EngineInterface): Promise<void> {
  if (!(await holdsLock($))) return
  activeLease = (await $.fs.read(await queueFile($, '.running'))).trim()
  await $.state.set(isActive, true)
  ticks = 0
  activeSince = await $.clock.now()
  await refresh($)
  if (timer === undefined) timer = $.clock.every(TICK_MS, () => void refresh($).catch(() => {}))
  askedRows = Math.max(MIN_ROWS, wantedRows)
  void $.ui.open({ id: PANE, title: 'Queue', rows: askedRows })
}

// Command text alone never grants ownership. The CLI creates both files.
async function becameCoordinator($: EngineInterface): Promise<void> {
  if (!(await holdsLock($))) return
  await activate($)
  // Renamed once the tool call has finished, not from inside it.
  $.clock.after(1000, () => void rename($).catch(() => {}))
}

async function fitHeight($: EngineInterface): Promise<void> {
  if (wantedRows === 0 || wantedRows === askedRows) return
  if ((await $.state.get(isActive)).value !== true) return
  askedRows = Math.max(MIN_ROWS, wantedRows)
  await $.ui.open({ id: PANE, title: 'Queue', rows: askedRows })
}

function minutes(ms: number): string {
  const m = Math.floor(ms / 60000)
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'queue-panel', description: 'Show the queue coordinator pane' })
    // A restarted or reloaded coordinator session still holds the lock: carry on.
    if (await holdsLock($)) {
      await $.state.set(isActive, false)
      await activate($)
    } else {
      deactivate()
      await $.state.set(isActive, false)
    }
    return next(e)
  })

  // Pushed when a usage window moves a whole point: sooner than the next refresh.
  on('session.measure', async ($, e, next) => {
    void checkUsage($, e.rateLimits).catch(() => {})
    return next(e)
  })

  on('command.run', { command: 'queue-panel' }, async $ => {
    if ((await $.state.get(isActive)).value === true || (await holdsLock($))) {
      await activate($)
      return { text: 'Queue pane opened.' }
    }
    return { text: 'The queue pane runs in the coordinator session. /queue-start makes this session the coordinator.' }
  })

  on('tool.call', async ($, e, next) => {
    // While the queue is paused for the usage limit, no new worker, merge agent or subagent
    // starts in this session. Only the coordinator's pane ever sets the pause.
    if (e.tool === 'Agent') {
      const pause = (await $.state.get(limitPause)).value
      if (pause && (await $.state.get(isActive)).value === true) {
        const until = pause.resetsAt ? ` until ${pause.resetsAt}` : ' until the user lifts it'
        return {
          deny: `The queue is paused for the usage limit (${windowName(pause.kind)} window at ${pause.percent}%)${until}. Start no agents until it resumes.`,
        }
      }
    }
    // The bookkeeping never holds up or fails a tool call.
    if (e.agentId !== undefined) {
      void recordTool($, e.agentId, describeCall(e)).catch(() => {})
      return next(e)
    }
    const command = e.tool === 'Bash' || e.tool === 'PowerShell' ? e.command : ''
    const lockCall = LOCK_CALL.exec(command)
    if (!lockCall) return next(e)
    const r = await next(e)
    const text = 'text' in r && typeof r.text === 'string' ? r.text : ''
    if (lockCall[1] === 'acquire' && /\bACQUIRED\b/.test(text)) {
      await becameCoordinator($).catch(() => {})
    } else if (lockCall[1] === 'release' && /\bRELEASED\b/.test(text)) {
      deactivate()
      void $.state.set(isActive, false).catch(() => {})
    }
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = (await $.state.get(tasks)).value ?? []
    const t = (await $.state.get(now)).value ?? 0
    const seen = (await $.state.get(firstSeen)).value ?? {}
    const tools = (await $.state.get(lastTool)).value ?? {}
    const cap = (await $.state.get(maxWorkers)).value ?? 4
    const peers = (await $.state.get(sessions)).value ?? []
    const stale = (await $.state.get(queueError)).value ?? ''
    const pause = (await $.state.get(limitPause)).value ?? null
    const pauseText = pause
      ? `Paused: ${windowName(pause.kind)} usage at ${pause.percent}%, ` +
        (pause.resetsAt ? `resumes after ${pause.resetsAt.slice(0, 16).replace('T', ' ')} UTC` : 'until lifted')
      : ''
    // An agent that handed back its report is finished, even while a background shell it left
    // behind keeps it listed. A resumed one is running again, so it shows.
    const agents: AgentInfo[] = (await $.agent.list()).filter(
      a => !ENDED.includes(a.status) && (a.status === 'running' || tools[a.id]?.text !== HANDBACK),
    )
    // Outside the terminal bodyColumns is only a guess (far too small in the VS Code panel),
    // so there the columns stack, nothing is cut here, and each row truncates at the real edge.
    const native = e.surface !== 'terminal'
    const cut = (s: string, n: number): string =>
      native || s.length <= n ? s : s.slice(0, Math.max(1, n - 3)) + '...'

    // Workers are the agents this session started; the rest hang under the agent that
    // started them.
    const ids = new Set(agents.map(a => a.id))
    const workers = agents.filter(a => a.parentId === undefined || !ids.has(a.parentId))
    const childrenOf = (id: string): AgentInfo[] => agents.filter(a => a.parentId === id)
    const subagents = agents.length - workers.length

    const count = (tag: string): number => list.filter(x => x.tag === tag).length
    const untagged = list.filter(x => x.tag === '')
    // Paused tasks resume first, so they head the Next list.
    const waiting = [...list.filter(x => x.tag === 'paused'), ...untagged].filter(x => !x.question)
    const questions = list.filter(x => x.question || ['question','failed','blocked'].includes(x.tag))
    const ready = list.filter(x => x.tag === 'done' && !x.merged && x.branch && !x.question)
    const merges = workers.filter(w => w.description?.startsWith('merge into ')).length
    const merged = list.filter(x => x.tag === 'done' && x.merged !== undefined).length
    const unmerged = list.filter(x => x.tag === 'done' && x.merged === undefined).length
    const parts: [number, string][] = [
      [untagged.length, 'waiting'],
      [count('paused'), 'paused'],
      [count('running'), 'running'],
      [questions.length, questions.length === 1 ? 'question' : 'questions'],
      [merged, 'done (merged)'],
      [unmerged, 'done (not merged)'],
      [count('held'), 'held'],
      [count('blocked'), 'blocked'],
      [count('failed'), 'failed'],
    ]
    const summary =
      parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(', ') || 'empty'
    const byAgent = new Map(list.filter(x => x.agent).map(x => [x.agent as string, x]))

    // Columns side by side when the pane is wide enough: workers, then questions and next
    // tasks, then sessions. Narrow panes stack them.
    const body = Math.max(30, e.props.bodyColumns)
    const hasTasks = questions.length > 0 || waiting.length > 0 || ready.length > 0
    const columns = native ? 1 : Math.min(hasTasks ? 3 : 2, body >= 150 ? 3 : body >= 100 ? 2 : 1)
    const colWidth = Math.floor(body / columns) - 2
    const boxWidth = native ? undefined : colWidth

    // Green: running a turn. Yellow: waiting on its own subagents or other background work.
    // Gray: pending or idle.
    const dot = (a: AgentInfo): string =>
      a.status === 'running' ? 'success' : a.status === 'waiting' ? 'warning' : 'inactive'
    const age = (a: AgentInfo): string => {
      const start = seen[a.id]
      return t && start !== undefined ? minutes(t - start) : ''
    }

    const agentRows = (a: AgentInfo, depth: number): JSX.Element[] => {
      const indent = '  '.repeat(depth)
      const task = byAgent.get(a.id) ?? (a.name ? byAgent.get(a.name) : undefined)
      const title = task?.title ?? a.description
      const event = tools[a.id]
      const tool = event ? event.text + (t - event.at >= 60000 ? ' · ' + minutes(t - event.at) + ' ago' : '') : ''
      const ageText = age(a)
      const room = colWidth - indent.length - 2 - ageText.length - 1
      const rows: JSX.Element[] = [
        <Text wrap="truncate-end">
          {indent}
          <Text color={dot(a)}>{depth === 0 ? '\u25CF ' : '\u2514 '}</Text>
          {depth === 0 ? <Text bold>{cut(title, room)}</Text> : cut(title, room)}{' '}
          <Text dimColor>{ageText}</Text>
        </Text>,
      ]
      if (tool !== '') {
        rows.push(<Text dimColor wrap="truncate-end">{indent + '    ' + cut(tool, colWidth - indent.length - 4)}</Text>)
      }
      for (const child of childrenOf(a.id)) rows.push(...agentRows(child, depth + 1))
      return rows
    }

    const workerColumn = (
      <Box flexDirection="column" width={boxWidth}>
        <Text>
          <Text bold>Workers {workers.length - merges}/{cap}</Text>
          {merges > 0 && <Text dimColor> + {merges} merge</Text>}
          {subagents > 0 && <Text dimColor> + {subagents} {subagents === 1 ? 'subagent' : 'subagents'}</Text>}
        </Text>
        {workers.length === 0 && <Text dimColor>  none running</Text>}
        {workers.flatMap(w => agentRows(w, 0))}
      </Box>
    )

    const tasksColumn = (
      <Box flexDirection="column" width={boxWidth}>
        {questions.length > 0 && <Text bold>Needs you</Text>}
        {questions.map(q => (
          <Text wrap="truncate-end">
            <Text color="warning">? </Text>
            {cut(`${q.id ?? ''} ${q.title}: ${q.question ?? q.reason ?? q.tag}`, colWidth - 2)}
          </Text>
        ))}
        {ready.length > 0 && <Text bold>Ready to try · /queue-preview</Text>}
        {ready.slice(0, 3).map(q => (
          <Text wrap="truncate-end">{cut((q.foresight && !q.accepted ? 'Idea · ' : '') + q.title, colWidth)}</Text>
        ))}
        {waiting.length > 0 && <Text bold>Waiting</Text>}
        {waiting.slice(0, 5).map(w => (
          <Text dimColor wrap="truncate-end">  {cut(w.title + (w.reason ? ' · ' + w.reason : ''), colWidth - 2)}</Text>
        ))}
        {waiting.length > 5 && <Text dimColor>  and {waiting.length - 5} more</Text>}
      </Box>
    )

    const sessionsColumn = (
      <Box flexDirection="column" width={boxWidth}>
        <Text bold>Sessions</Text>
        {peers.length === 0 && <Text dimColor>  none found</Text>}
        {peers.map(p => (
          <Text wrap="truncate-end">
            {'  '}
            {cut(p.name, colWidth - 14)} <Text dimColor>{cut(p.status, 11)}</Text>
          </Text>
        ))}
      </Box>
    )

    const workerRows = workers.flatMap(w => agentRows(w, 0)).length || 1
    const tasksRows =
      (questions.length > 0 ? 1 + questions.length : 0) +
      (ready.length > 0 ? 1 + Math.min(ready.length, 3) : 0) +
      (waiting.length > 0 ? 1 + Math.min(5, waiting.length) + (waiting.length > 5 ? 1 : 0) : 0)
    const sessionRows = 1 + Math.max(1, peers.length)
    const tallest =
      columns === 3
        ? Math.max(1 + workerRows, tasksRows, sessionRows)
        : columns === 2
          ? Math.max(1 + workerRows, tasksRows + sessionRows)
          : 1 + workerRows + tasksRows + sessionRows
    wantedRows = 1 + (stale === '' ? 0 : 1) + (pause ? 1 : 0) + tallest

    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text bold>Queue </Text>
          {stale !== '' && <Text color="warning">(stale) </Text>}
          <Text dimColor>{cut(summary, body - 16)}</Text>
        </Text>
        {stale !== '' && (
          <Text color="warning" wrap="truncate-end">
            {cut(`Not updating: ${stale}`, body)}
          </Text>
        )}
        {pause && (
          <Text color="warning" wrap="truncate-end">
            {cut(pauseText, body)}
          </Text>
        )}
        {columns === 3 && (
          <Box flexDirection="row" columnGap={2}>
            {workerColumn}
            {tasksColumn}
            {sessionsColumn}
          </Box>
        )}
        {columns === 2 && (
          <Box flexDirection="row" columnGap={2}>
            {workerColumn}
            <Box flexDirection="column" width={boxWidth}>
              {hasTasks && tasksColumn}
              {sessionsColumn}
            </Box>
          </Box>
        )}
        {columns === 1 && (
          <Box flexDirection="column">
            {hasTasks && tasksColumn}
            {workerColumn}
            {sessionsColumn}
          </Box>
        )}
      </Box>
    )
  })
}
