// The usage-limit pause: .claude/queue/.limit-pause. The pane writes it when the 5-hour or
// weekly usage limit reaches usage_pause_percent, and empties or removes it once the limit has
// reset; an empty file means no pause.
// While it is there the coordinator starts no worker and no merge agent.
//
// It holds { kind, percent, resetsAt?, since }: the window that went over, how much of it was
// used, when it resets (ISO 8601; absent when the reading gave no reset time, and then the
// pause lasts until the user lifts it) and when the pause began.
import fs from 'node:fs'
import path from 'node:path'

import { loadConfig } from './config.mjs'
import { queueDir } from './repo.mjs'

export function pausePath(root) {
  return path.join(queueDir(root), '.limit-pause')
}

export function readPause(root) {
  try {
    return JSON.parse(fs.readFileSync(pausePath(root), 'utf8'))
  } catch {
    return null
  }
}

const WINDOW_NAMES = { five_hour: '5-hour', seven_day: 'weekly' }

export function windowName(kind) {
  return WINDOW_NAMES[kind] ?? kind
}

// [line, exit code] for `limit status` and `limit clear`.
export function limit(root, action) {
  const pause = readPause(root)
  const at = loadConfig(root).usage_pause_percent
  if (action === 'status' || action === undefined) {
    const setting = at > 0 ? `pauses at ${at}%` : 'usage pause off (usage_pause_percent is 0)'
    if (!pause) return [`RUNNING ${setting}`, 0]
    const until = pause.resetsAt ? `until ${pause.resetsAt}` : 'until lifted (no reset time was given)'
    return [`PAUSED ${windowName(pause.kind)} limit at ${pause.percent}% since ${pause.since}, ${until}; ${setting}`, 0]
  }
  if (action === 'clear') {
    if (!pause) return ['NOT PAUSED', 0]
    fs.rmSync(pausePath(root), { force: true })
    return ['CLEARED (the pane pauses again if the limit is still over usage_pause_percent)', 0]
  }
  return [`unknown limit action: ${action} (status, clear)`, 2]
}
