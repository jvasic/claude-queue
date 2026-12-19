import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, test } from 'node:test'

import { budget, check, inHours, minutesLeft } from '../scripts/lib/foresight.mjs'
import { cleanup, cli, makeRepo, q, writeQueue } from './helpers.mjs'

const repos = []
after(() => repos.forEach(cleanup))

const HOUR = 3_600_000
const night = new Date(2026, 11, 16, 23, 30).getTime()
const week = (percent, resetInHours, nowMs = night) => ({ kind: 'seven_day', percentUsed: percent, resetsAt: new Date(nowMs + resetInHours * HOUR).toISOString() })
const five = (percent, nowMs = night) => ({ kind: 'five_hour', percentUsed: percent, resetsAt: new Date(nowMs + HOUR).toISOString() })

test('hours: across midnight, and the minutes left', () => {
  assert.equal(inHours('22:00-07:00', new Date(2026, 11, 16, 2)), true)
  assert.equal(inHours('22:00-07:00', new Date(2026, 11, 16, 9)), false)
  assert.equal(minutesLeft('22:00-07:00', new Date(2026, 11, 16, 23, 30)), 450)
  assert.equal(minutesLeft('', new Date()), Infinity)
})

test('budget: spreads the spare weekly usage over the nights left, all of it near the reset', () => {
  const b = (limits, startWeekly) => budget({ limits, pauseAt: 95, nowMs: night, startWeekly })
  assert.equal(b([week(40, 100), five(5)]).level, 'roomy', '45% spare over 5 nights')
  assert.equal(b([week(30, 160)]).level, 'normal', '55% spare over 7 nights')
  assert.equal(b([week(83, 20)]).level, 'tight', 'little left, but the reset is near: all 2% of it')
  assert.equal(b([week(84, 100)]).level, 'none', 'almost nothing spare and days to go')
  assert.equal(b([week(40, 10)]).share, 45, 'reset within a day: the whole spare')
  assert.equal(b([week(49, 100)], 40).level, 'none', 'tonight\'s 9% share already spent')
  assert.equal(b([week(45, 100)], 40).share, 4, 'what is left of it')
  assert.equal(b([week(10, 100), five(85)]).level, 'none', 'the 5-hour window is near the pause')
  assert.equal(b([]).level, 'none', 'no reading: no autonomous work')
})

function quietRepo(config = {}) {
  const root = makeRepo({ foresight: true, foresight_hours: '', foresight_idle_minutes: 60, foresight_max_percent: 20, max_workers: 4, ...config })
  repos.push(root)
  writeQueue(root, ['[done] Old work', '> branch: queue/old-work'])
  fs.writeFileSync(q(root, '.last-prompt'), new Date(night - 3 * HOUR).toISOString() + '\n')
  fs.writeFileSync(q(root, '.usage'), JSON.stringify({ at: new Date(night).toISOString(), rateLimits: [week(40, 100)] }))
  return root
}

const idleMachine = { nowMs: night, cpu: () => 5, memFree: () => 60 }

test('check: READY when quiet, with the budget; WAIT names every reason', () => {
  const root = quietRepo()
  const ready = check(root, idleMachine)
  assert.equal(ready.code, 0, ready.lines.join('\n'))
  assert.match(ready.lines[0], /^READY night 2026-12-16, 4 free slots/)
  assert.match(ready.lines.join('\n'), /BUDGET roomy/)
  const state = JSON.parse(fs.readFileSync(q(root, 'foresight', 'state.json'), 'utf8'))
  assert.equal(state.start_weekly, 40, 'tonight starts from the current reading')

  // Spending moves the budget down.
  fs.writeFileSync(q(root, '.usage'), JSON.stringify({ at: new Date(night).toISOString(), rateLimits: [week(47, 100)] }))
  assert.match(check(root, idleMachine).lines.join('\n'), /BUDGET tight[\s\S]*7\.0% spent/)

  writeQueue(root, ['A task of the user'], ['[running] One', '> agent: a1'], ['[running] Two', '> agent: a2'], ['[running] Three', '> agent: a3'])
  fs.writeFileSync(q(root, '.last-prompt'), new Date(night - 10 * 60_000).toISOString())
  fs.mkdirSync(q(root, 'contracts'))
  fs.writeFileSync(q(root, 'contracts', 'billing-v2.md'), '# Contract: Billing v2\nStatus: running\n')
  const busy = check(root, { nowMs: night, cpu: () => 95, memFree: () => 5 })
  assert.equal(busy.code, 3)
  for (const why of [/wrote 10 minutes ago/, /contract billing-v2 is running/, /1 task of the user's waits/, /3 of 4 slots are busy/, /CPU 95%/, /5% free/]) {
    assert.match(busy.lines[0], why)
  }
})

test('check: off, outside the hours, and paused all wait', () => {
  const root = quietRepo({ foresight: false, foresight_hours: '01:00-05:00' })
  fs.writeFileSync(q(root, '.limit-pause'), '{"kind":"five_hour","percent":96,"since":"x"}')
  const r = check(root, idleMachine)
  assert.match(r.lines[0], /foresight is off.*outside the foresight hours.*paused for the usage limit/)
  assert.equal(fs.existsSync(q(root, 'foresight', 'state.json')), false, 'no night starts while waiting')
})

test('the prompt hook notes the user, not the pane', () => {
  const root = quietRepo()
  fs.writeFileSync(q(root, '.runner-session'), 's1\n')
  fs.writeFileSync(q(root, '.running'), 'x\n')
  fs.writeFileSync(q(root, '.last-prompt'), 'old\n')
  cli(['hook', 'prompt-submit'], root, JSON.stringify({ session_id: 's1', cwd: root, prompt: '[task-queue] Foresight: ...' }))
  assert.equal(fs.readFileSync(q(root, '.last-prompt'), 'utf8'), 'old\n')
  cli(['hook', 'prompt-submit'], root, JSON.stringify({ session_id: 'other', cwd: root, prompt: 'hi' }))
  assert.equal(fs.readFileSync(q(root, '.last-prompt'), 'utf8'), 'old\n', 'another session does not count')
  cli(['hook', 'prompt-submit'], root, JSON.stringify({ session_id: 's1', cwd: root, prompt: 'status?' }))
  assert.ok(!Number.isNaN(Date.parse(fs.readFileSync(q(root, '.last-prompt'), 'utf8').trim())))
})

test('config: foresight settings', () => {
  const root = makeRepo({})
  repos.push(root)
  const show = cli(['config', 'show'], root).out
  assert.match(show, /foresight = off/)
  assert.match(show, /foresight_hours = "22:00-07:00"/)
  assert.equal(cli(['config', 'set', 'foresight', 'true'], root).code, 0)
  assert.match(cli(['config', 'show'], root).out, /foresight = true \(experimental\)/)
  assert.equal(cli(['config', 'set', 'foresight_hours', '25:00-07:00'], root).code, 1)
  assert.equal(cli(['config', 'set', 'foresight_hours', '23:30-06:00'], root).code, 0)
  assert.equal(cli(['config', 'set', 'foresight_idle_minutes', '2'], root).code, 1)
  assert.equal(cli(['config', 'set', 'foresight_idle_minutes', '90'], root).code, 0)
  assert.match(cli(['foresight', 'check'], root).out, /^(READY|WAIT)/)
})
