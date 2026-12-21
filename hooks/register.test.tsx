import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { FORESIGHT_PROMPT, RESUME_PROMPT, findQueueDir, inHours, overLimit, parseListing, parseQueue, pausePrompt, queueQuiet, resumeDue } from './register'

const QUEUE = [
  '---',
  '[running] Billing page totals',
  '> branch: queue/billing-page-totals',
  '> agent: a1',
  'Show totals per month.',
  '---',
  '[question] Export CSV',
  '> question: All columns or only visible ones?',
  'Add CSV export.',
  '---',
  '[question] Answered one',
  '> question: Old?',
  '> answer: yes',
  '---',
  '[done] Old task',
  '> merged: batch/one',
  '---',
  'Plain waiting task',
  'body',
  '',
].join('\n')

describe('parseQueue', () => {
  test('reads titles, tags and notes', async () => {
    const tasks = parseQueue(QUEUE)
    expect(tasks.map(t => t.tag)).toEqual(['running', 'question', 'question', 'done', ''])
    expect(tasks[0]?.title).toBe('Billing page totals')
    expect(tasks[0]?.agent).toBe('a1')
    expect(tasks[0]?.branch).toBe('queue/billing-page-totals')
    expect(tasks[1]?.question).toBe('All columns or only visible ones?')
    expect(tasks[2]?.question).toBeUndefined()
    expect(tasks[3]?.merged).toBe('batch/one')
    expect(tasks[4]?.title).toBe('Plain waiting task')
  })

  test('handles CRLF and an empty file', async () => {
    expect(parseQueue(QUEUE.replace(/\n/g, '\r\n')).length).toBe(5)
    expect(parseQueue('')).toEqual([])
  })
})

test('the pane draws with no workers on the terminal', async ($, on) => {
  on('agent.list', () => ({ value: [] }))
  const ui = await $.ui.mount({
    plugin: 'task-queue',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'queue',
    props: {
      title: 'Queue',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
    } as never,
  })
  expect(await ui.find({ type: 'Text', text: /none running/ })).toBeDefined()
  await ui.unmount()
})

test('subagents hang under the worker that started them, in columns when wide', async ($, on) => {
  on('agent.list', () => ({
    value: [
      { id: 'w1', description: 'Terms page', type: 'general-purpose', status: 'waiting' },
      { id: 's1', description: 'Find ADRs', type: 'Explore', status: 'running', parentId: 'w1' },
    ] as never,
  }))
  const ui = await $.ui.mount({
    plugin: 'task-queue',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'queue',
    props: { title: 'Queue', isFocused: false, bodyColumns: 160, placement: 'inline' } as never,
  })
  expect(await ui.find({ type: 'Text', text: /Workers 1\/4/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 subagent$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Find ADRs/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Sessions/ })).toBeDefined()
  await ui.unmount()
})

test('outside the terminal a small bodyColumns does not cut a long title', async ($, on) => {
  const title = 'A worker title that is much longer than forty characters and keeps going on'
  on('agent.list', () => ({
    value: [{ id: 'w1', description: title, type: 'general-purpose', status: 'running' }] as never,
  }))
  const ui = await $.ui.mount({
    plugin: 'task-queue',
    surface: 'vscode',
    component: 'Pane',
    requestId: 'queue',
    props: { title: 'Queue', isFocused: false, bodyColumns: 40, placement: 'inline' } as never,
  })
  expect(await ui.find({ type: 'Text', text: new RegExp(title) })).toBeDefined()
  await ui.unmount()
})

test('parseListing reads every session line of the ListAgents text', async () => {
  const dot = '\u00b7'
  const text = [
    'This session is Queue Coordinator Cobalt [f5361f] - the name other sessions use.',
    '',
    'Peer sessions (6):',
    `  Docs rewrite [f656c2]  ${dot}  interactive  ${dot}  idle  ${dot}  started 4h ago`,
    `  API client [df8ec4]  ${dot}  interactive  ${dot}  idle  ${dot}  started 5h ago`,
    `  Main chat [c315e2]  ${dot}  interactive  ${dot}  busy  ${dot}  started 6h ago`,
    `  Release prep [be3724]  ${dot}  interactive  ${dot}  idle  ${dot}  started 6h ago`,
    `  my-repo-6d [01cfe4]  ${dot}  interactive  ${dot}  idle  ${dot}  started 6h ago`,
    `  Ops (servers) [081d87]  ${dot}  interactive  ${dot}  idle  ${dot}  started 1h ago`,
  ].join('\n')
  const peers = parseListing(text)
  expect(peers.map(p => p.name)).toEqual([
    'Docs rewrite',
    'API client',
    'Main chat',
    'Release prep',
    'my-repo-6d',
    'Ops (servers)',
  ])
  expect(peers[2]?.status).toBe('busy')
  expect(peers[0]?.kind).toBe('Peer sessions')
})

test('a held task is its own tag, not waiting', async () => {
  const tasks = parseQueue(['---', '[held] Package upgrades', 'later', '---', 'Plain task', ''].join('\n'))
  expect(tasks.map(t => t.tag)).toEqual(['held', ''])
  expect(tasks.filter(t => t.tag === '').length).toBe(1)
})

test('only the initial queue heading is skipped', async () => {
  expect(parseQueue('# Task queue\n\n---\n')).toEqual([])
  const tasks = parseQueue('# Task queue\r\n\r\n---\r\n# Task queue\r\n---\r\n[held] Later')
  expect(tasks.map(t => t.title)).toEqual(['# Task queue', 'Later'])
})

test('the [notes] block is not a task', async () => {
  const text = [
    '---',
    '[notes] RESUME NOTES (coordinator; read first, not a task)',
    '> waits: package upgrades after deploy',
    'Batch billing merged; push waits for the user.',
    '---',
    '[held] Package upgrades',
    '---',
    'Plain task',
    '',
  ].join('\n')
  const tasks = parseQueue(text)
  expect(tasks.map(t => t.tag)).toEqual(['held', ''])
  expect(tasks.some(t => t.title.startsWith('RESUME NOTES'))).toBe(false)
})

test('a paused task is its own tag, not waiting', async () => {
  const tasks = parseQueue(['---', '[paused] Resume me', '> done: x', '---', 'Plain task', ''].join('\n'))
  expect(tasks.map(t => t.tag)).toEqual(['paused', ''])
})

// A project at /repo whose shell has cd'd into a subfolder: only absolute paths under the
// project root reach the files, so a read relative to the working directory fails. Returns
// the files (to change them) and what the plugin wrote, opened and ran.
type Seen = { writes: string[]; opened: number; renamed: string[]; clock: ReturnType<typeof mock.clock> }

function project(on: On, files: Record<string, string>, agents: () => unknown[] = () => []): Seen {
  const seen: Seen = { writes: [], opened: 0, renamed: [], clock: mock.clock(on, { now: 1000 }) }
  on('session.root', () => ({ value: '/repo' }))
  on('session.cwd', () => ({ value: '/repo/.claude/queue' }))
  on('session.id', () => ({ value: 'me' }))
  // The engine hands these hooks the path resolved (C:\\repo\\... on Windows): compare it
  // in one spelling.
  const norm = (p: string): string => p.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
  on('fs.exists', (_, e) => ({
    value: Object.keys(files).some(p => p === norm(e.path) || p.startsWith(norm(e.path) + '/')),
  }))
  on('fs.read', (_, e) => {
    const text = files[norm(e.path)]
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    files[norm(e.path)] = e.text
    seen.writes.push(norm(e.path))
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'queue-panel' } }))
  on('command.run', (_, e) => {
    seen.renamed.push(e.args)
    return { text: '' }
  })
  on('agent.list', () => ({ value: agents() as never }))
  on('ui.open', () => {
    seen.opened++
    return { value: { isPlaced: true } }
  })
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash') {
      const text = /lock acquire/.test(e.command) ? files['/test/acquire-answer'] ?? 'ACQUIRED' : 'RELEASED'
      return { result: { stdout: text, stderr: '', interrupted: false }, text } as never
    }
    return { result: { listing: '' } } as never
  })
  return seen
}

const HELD = { '/repo/.claude/queue/.runner-session': 'me\n', '/repo/.claude/queue/.running': '12345678-1234-1234-abcd-abcdefabcdef\n' }

const OPEN_PANE = {
  command: 'queue-panel',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 200 },
} as const

const PANE_PROPS = {
  plugin: 'task-queue',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'queue',
  props: { title: 'Queue', isFocused: false, bodyColumns: 200, placement: 'inline' } as never,
} as const

// As a coordinator often runs it: through a shell function named Q.
const ACQUIRE = { tool: 'Bash', command: 'Q() { node "/plugin/scripts/queue.mjs" "$@"; }; Q lock acquire' } as const

test('the pane reads the queue from the project root, not the working directory', async ($, on) => {
  project(on, {
    ...HELD,
    '/repo/.claude/queue/queue.md': QUEUE,
    '/repo/.claude/queue/config.json': '{"max_workers": 6}',
  })
  await $.command.run(OPEN_PANE)
  const ui = await $.ui.mount(PANE_PROPS)
  expect(await ui.find({ type: 'Text', text: /1 running/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Workers 0\/6/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Not updating/ })).toBeUndefined()
  await ui.unmount()
})

test('a worker that handed back its report leaves the list, and returns when resumed', async ($, on) => {
  let status = 'idle'
  const files = { ...HELD, '/repo/.claude/queue/queue.md': QUEUE, '/repo/.claude/queue/config.json': '{}' }
  const seen = project(on, files, () => [{ id: 'a1', description: 'Billing', type: 'general-purpose', status }])
  await $.command.run(OPEN_PANE)
  await $.tool.call({ tool: 'SubagentHandback', agentId: 'a1' } as never)
  // The pane records the call without holding it up: let that finish.
  await seen.clock.advance(3_000)
  const done = await $.ui.mount(PANE_PROPS)
  expect(await done.find({ type: 'Text', text: /Workers 0\/4/ })).toBeDefined()
  await done.unmount()

  status = 'running'
  const resumed = await $.ui.mount(PANE_PROPS)
  expect(await resumed.find({ type: 'Text', text: /Workers 1\/4/ })).toBeDefined()
  await resumed.unmount()
})

test('a queue file that cannot be read is shown as stale, with its path', async ($, on) => {
  const files: Record<string, string> = {
    ...HELD,
    '/repo/.claude/queue/queue.md': QUEUE,
    '/repo/.claude/queue/config.json': '{}',
  }
  project(on, files)
  await $.command.run(OPEN_PANE)
  delete files['/repo/.claude/queue/queue.md']
  await $.command.run(OPEN_PANE)
  const ui = await $.ui.mount(PANE_PROPS)
  expect(
    await ui.find({ type: 'Text', text: /Not updating: queue file not found at \/repo\/\.claude\/queue\/queue\.md/ }),
  ).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\(stale\)/ })).toBeDefined()
  await ui.unmount()
})

test('a session that is not the coordinator opens no pane and starts no timer', async ($, on) => {
  const seen = project(on, { '/repo/.claude/queue/config.json': '{}', '/repo/.claude/queue/queue.md': QUEUE })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const r = await $.command.run(OPEN_PANE)
  expect(r.text).toMatch(/runs in the coordinator session/)
  expect(seen.opened).toBe(0)
  expect(seen.writes).toEqual([])
})

test('the pane opens and the session is renamed only after its own acquire succeeds', async ($, on) => {
  const files: Record<string, string> = {
    '/repo/.claude/queue/config.json': '{}',
    '/repo/.claude/queue/queue.md': QUEUE,
    '/test/acquire-answer': 'LOCKED',
  }
  const seen = project(on, files)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  await $.tool.call(ACQUIRE)
  expect(seen.opened).toBe(0)
  expect(seen.renamed).toEqual([])

  files['/test/acquire-answer'] = 'ACQUIRED'
  Object.assign(files, HELD)
  await $.tool.call(ACQUIRE)
  expect(files['/repo/.claude/queue/.runner-session']).toBe('me\n')
  expect(seen.opened).toBeGreaterThan(0)
  await seen.clock.advance(1000)
  expect(seen.renamed.some(a => a.startsWith('Queue Coordinator '))).toBe(true)
})

test('the coordinator refreshes the lock every minute and stops when another session holds it', async ($, on) => {
  const files: Record<string, string> = {
    ...HELD,
    '/repo/.claude/queue/config.json': '{}',
    '/repo/.claude/queue/queue.md': QUEUE,
  }
  const seen = project(on, files)
  const clock = seen.clock
  await $.command.run(OPEN_PANE)
  const before = seen.writes.filter(p => p.includes('/.heartbeat-')).length
  await clock.advance(61_000)
  expect(seen.writes.filter(p => p.includes('/.heartbeat-')).length).toBeGreaterThan(before)

  files['/repo/.claude/queue/.runner-session'] = 'someone-else\n'
  await clock.advance(61_000)
  const after = seen.writes.filter(p => p.includes('/.heartbeat-')).length
  await clock.advance(61_000)
  expect(seen.writes.filter(p => p.includes('/.heartbeat-')).length).toBe(after)
})

test('a session started in a subfolder finds .claude/queue/ in a parent, Windows paths too', async () => {
  const seen: string[] = []
  const found = await findQueueDir('C:\\repo\\backend\\app', async p => {
    seen.push(p)
    return p === 'C:\\repo\\.claude\\queue\\config.json'
  })
  expect(found).toBe('C:\\repo\\.claude\\queue')
  expect(seen).toEqual([
    'C:\\repo\\backend\\app\\.claude\\queue\\config.json',
    'C:\\repo\\backend\\.claude\\queue\\config.json',
    'C:\\repo\\.claude\\queue\\config.json',
  ])
})

test('no .claude/queue/ anywhere up the tree finds nothing', async () => {
  const seen: string[] = []
  const found = await findQueueDir('/home/me/repo', async p => {
    seen.push(p)
    return false
  })
  expect(found).toBeUndefined()
  expect(seen).toEqual([
    '/home/me/repo/.claude/queue/config.json',
    '/home/me/.claude/queue/config.json',
    '/home/.claude/queue/config.json',
    '/.claude/queue/config.json',
  ])
})

describe('usage limits', () => {
  const now = Date.parse('2026-12-04T12:00:00Z')
  const inAnHour = '2026-12-04T13:00:00Z'
  const tomorrow = '2026-12-05T09:00:00Z'

  test('no pause below the threshold, or with the pause off', async () => {
    expect(overLimit([{ kind: 'five_hour', percentUsed: 97.9, resetsAt: inAnHour }], 98, now)).toBeUndefined()
    expect(overLimit([{ kind: 'five_hour', percentUsed: 100, resetsAt: inAnHour }], 0, now)).toBeUndefined()
    expect(overLimit([], 98, now)).toBeUndefined()
  })

  test('a window at the threshold pauses until it resets', async () => {
    const p = overLimit([{ kind: 'five_hour', percentUsed: 98, resetsAt: inAnHour }], 98, now)
    expect(p?.kind).toBe('five_hour')
    expect(p?.resetsAt).toBe(inAnHour)
    expect(p?.since).toBe('2026-12-04T12:00:00.000Z')
  })

  test('a reading from before its reset counts for nothing', async () => {
    expect(overLimit([{ kind: 'five_hour', percentUsed: 99, resetsAt: '2026-12-04T11:59:00Z' }], 98, now)).toBeUndefined()
  })

  test('with two windows over, the later reset wins; no reset time holds it open', async () => {
    const both = [
      { kind: 'five_hour', percentUsed: 99, resetsAt: inAnHour },
      { kind: 'seven_day', percentUsed: 98.5, resetsAt: tomorrow },
    ]
    expect(overLimit(both, 98, now)?.kind).toBe('seven_day')
    const open = overLimit([...both, { kind: 'spend_limit', percentUsed: 100 }], 98, now)
    expect(open?.kind).toBe('spend_limit')
    expect(open?.resetsAt).toBeUndefined()
  })

  test('resume waits a minute past the reset, and never without a reset time', async () => {
    const p = { kind: 'five_hour', percent: 98, resetsAt: inAnHour, since: '' }
    expect(resumeDue(p, Date.parse(inAnHour))).toBe(false)
    expect(resumeDue(p, Date.parse(inAnHour) + 60_000)).toBe(true)
    expect(resumeDue({ kind: 'spend_limit', percent: 100, since: '' }, now + 1e9)).toBe(false)
  })

  test('the prompts name the window, the percent and the skill section', async () => {
    const text = pausePrompt({ kind: 'seven_day', percent: 98.2, resetsAt: tomorrow, since: '' }, 98)
    expect(text).toContain("weekly window is at 98.2% (the queue pauses at 98%)")
    expect(text).toMatch(/Usage limit pause/)
    expect(text).toMatch(new RegExp(tomorrow))
    expect(RESUME_PROMPT).toMatch(/usage limit has reset/)
  })
})

test('the coordinator pauses at the usage limit, refuses agents, and resumes after the reset', async ($, on) => {
  const files: Record<string, string> = {
    ...HELD,
    '/repo/.claude/queue/config.json': '{"usage_pause_percent": 95}',
    '/repo/.claude/queue/queue.md': QUEUE,
  }
  const seen = project(on, files)
  const resetsAt = new Date(1000 + 20_000).toISOString()
  let percent = 90
  on('session.usage', () => ({
    value: { startedAt: 0, context: {} as never, rateLimits: [{ kind: 'five_hour', percentUsed: percent, resetsAt }] },
  }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined } as never
  })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text } as never
  })
  // The pane clears the file with an empty write before removing it.
  const pauseFile = (): string => files['/repo/.claude/queue/.limit-pause'] ?? ''
  await $.command.run(OPEN_PANE)
  await seen.clock.advance(3_000)
  expect(pauseFile()).toBe('')

  percent = 95
  await seen.clock.advance(3_000)
  const pause = JSON.parse(pauseFile() || 'null')
  expect(pause?.kind).toBe('five_hour')
  expect(pause?.resetsAt).toBe(resetsAt)
  expect(prompts.filter(p => p.includes('Usage limit:')).length).toBe(1)
  const refused = await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)
  expect('deny' in refused ? refused.deny : '').toMatch(/paused for the usage limit/)

  await seen.clock.advance(3_000)
  expect(prompts.filter(p => p.includes('Usage limit:')).length).toBe(1)

  // A minute past the reset: the stale 95% reading no longer counts, and the queue resumes.
  await seen.clock.advance(80_000)
  // The resume prompt waits for an idle session, which a test never has: the toast says it.
  expect(pauseFile()).toBe('')
  await seen.clock.advance(3_000)
  expect(pauseFile()).toBe('')
  expect(toasts.filter(t => t.includes('the queue resumes')).length).toBe(1)
  const allowed = await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)
  expect('deny' in allowed).toBe(false)
})

describe('foresight', () => {
  const at = (h: number, m = 0): Date => new Date(2026, 11, 16, h, m)
  test('hours across midnight, within a day, and any time', async () => {
    expect(inHours('22:00-07:00', at(23))).toBe(true)
    expect(inHours('22:00-07:00', at(3))).toBe(true)
    expect(inHours('22:00-07:00', at(7))).toBe(false)
    expect(inHours('22:00-07:00', at(12))).toBe(false)
    expect(inHours('13:00-14:30', at(14, 15))).toBe(true)
    expect(inHours('', at(12))).toBe(true)
    expect(inHours('nonsense', at(12))).toBe(false)
  })
  test('quiet: no waiting task of the user, at most half the slots busy', async () => {
    const t = (tag: string): { title: string; tag: string } => ({ title: 'x', tag })
    expect(queueQuiet([t('done'), t('running'), t('held')], 4)).toBe(true)
    expect(queueQuiet([t('running'), t('running'), t('running')], 4)).toBe(false)
    expect(queueQuiet([t('')], 4)).toBe(false)
  })
  test('the prompt names the check and the skill section', async () => {
    expect(FORESIGHT_PROMPT).toMatch(/^\[task-queue\] Foresight/)
    expect(FORESIGHT_PROMPT).toMatch(/foresight check/)
    expect(FORESIGHT_PROMPT).toMatch(/"Foresight" section/)
  })
})

test('metadata ends at Prompt and a paused unanswered task needs a decision', async () => {
  const [task] = parseQueue('---\r\n[paused] Example\r\n> ID: Q1\r\n> question: Open?\r\nPrompt:\r\n> answer: example\r\n> free: no\r\n| ---\r\n')
  expect(task?.id).toBe('Q1')
  expect(task?.question).toBe('Open?')
  expect(queueQuiet(task ? [task] : [], 4)).toBe(false)
})

test('an acquire-looking response never overwrites the current owner', async ($, on) => {
  const files: Record<string, string> = {
    ...HELD, '/repo/.claude/queue/.runner-session': 'someone-else\n',
    '/repo/.claude/queue/config.json': '{}', '/repo/.claude/queue/queue.md': QUEUE,
  }
  const seen = project(on, files)
  await $.tool.call(ACQUIRE)
  expect(seen.opened).toBe(0)
  expect(files['/repo/.claude/queue/.runner-session']).toBe('someone-else\n')
})

test('a second window prevents a premature resume and a failed sample keeps its date', async ($, on) => {
  const files: Record<string, string> = {
    ...HELD, '/repo/.claude/queue/config.json': '{}', '/repo/.claude/queue/queue.md': QUEUE,
    '/repo/.claude/queue/.limit-pause': JSON.stringify({kind:'five_hour',percent:96,since:'',resetsAt:new Date(0).toISOString()}),
  }
  const seen = project(on, files)
  let unavailable = false
  on('session.usage', () => {
    if (unavailable) return { value: {startedAt:0,context:{} as never,rateLimits:[]} }
    return { value: { startedAt:0,context:{} as never,rateLimits:[{kind:'seven_day',percentUsed:97,resetsAt:new Date(1000000).toISOString()}] } }
  })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } as never })
  await $.command.run(OPEN_PANE)
  await seen.clock.advance(64_000)
  expect(JSON.parse(files['/repo/.claude/queue/.limit-pause'] ?? '{}').kind).toBe('seven_day')
  expect(prompts.filter(p => p.includes('has reset')).length).toBe(0)
  const sample = files['/repo/.claude/queue/.usage']
  expect(sample).toBeDefined()
  unavailable = true
  await seen.clock.advance(61_000)
  expect(files['/repo/.claude/queue/.usage']).toBe(sample)
})
