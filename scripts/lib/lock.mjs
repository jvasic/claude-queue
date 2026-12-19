// .running identifies the lease. A pane only touches that lease's own heartbeat,
// so an old timer cannot recreate a released lock or refresh its successor.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from './config.mjs'
import { exclusive, exists, queueDir, QueueError, atomicWrite } from './repo.mjs'

export const lockPath = root => path.join(queueDir(root), '.running')
export const markerPath = root => path.join(queueDir(root), '.runner-session')
const heartbeat = (root, lease) => path.join(queueDir(root), '.heartbeat-' + lease)
export const serialized = (root, fn) => exclusive(path.join(queueDir(root), '.transition'), fn)

export function ownership(root) {
  const file = lockPath(root)
  if (!exists(file)) return null
  const raw = fs.readFileSync(file, 'utf8').trim()
  const marker = exists(markerPath(root)) ? fs.readFileSync(markerPath(root), 'utf8').trim() : ''
  const lease = /^[0-9a-f-]{36}$/.test(raw) ? raw : ''
  const beat = heartbeat(root, lease)
  const time = Math.max(fs.statSync(file).mtimeMs, lease && exists(beat) ? fs.statSync(beat).mtimeMs : 0)
  return { lease, owner: marker, time }
}

export function isFresh(root, now = Date.now()) {
  const held = ownership(root)
  return !!held && now - held.time < Number(loadConfig(root).lock_stale_hours) * 3600000
}

export function assertOwner(root, opts = {}, required = true) {
  const held = ownership(root)
  if (!held && !required && !opts.lease) return
  const session = process.env.CLAUDE_CODE_SESSION_ID || opts.session
  if (!held || (held.owner ? session !== held.owner : !opts.lease) ||
      (opts.lease && opts.lease !== held.lease)) throw new QueueError('not the coordinator for this lease')
  return held
}

export function lock(root, action, env = process.env, opts = {}) {
  loadConfig(root)
  if (action === 'status') return isFresh(root) ? ['LOCKED', 1] : ['UNLOCKED', 0]
  const session = env.CLAUDE_CODE_SESSION_ID || opts.session || ''
  return serialized(root, () => {
    const old = ownership(root)
    if (action === 'acquire') {
      if (isFresh(root)) return ['LOCKED', 1]
      const lease = randomUUID()
      if (old) fs.unlinkSync(lockPath(root))
      if (session) atomicWrite(markerPath(root), session + '\n')
      else fs.rmSync(markerPath(root), { force: true })
      fs.writeFileSync(lockPath(root), lease + '\n', { flag: 'wx' })
      if (old?.lease) fs.rmSync(heartbeat(root, old.lease), { force: true })
      return ['ACQUIRED ' + lease, 0]
    }
    if (!old) return ['NOT HELD', 1]
    if (action === 'recover') {
      if (!opts.lease || old.lease !== opts.lease || isFresh(root)) throw new QueueError('recovery needs the matching stale lease')
    } else assertOwner(root, { ...opts, session })
    if (action === 'refresh') {
      const t = new Date()
      fs.utimesSync(lockPath(root), t, t)
      return ['REFRESHED', 0]
    }
    if (!['release','recover'].includes(action)) throw new QueueError('unknown lock action')
    fs.unlinkSync(lockPath(root))
    fs.rmSync(markerPath(root), { force: true })
    if (old.lease) fs.rmSync(heartbeat(root, old.lease), { force: true })
    return ['RELEASED', 0]
  })
}
