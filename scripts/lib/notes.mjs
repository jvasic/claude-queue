import fs from 'node:fs'
import path from 'node:path'
import { assertOwner, serialized } from './lock.mjs'
import { NOTES_HEADING, QUEUE_HEADING } from './queuefile.mjs'
import { assertLocal, atomicWrite, exists, gitOk, queueDir, QueueError } from './repo.mjs'

function sizeReport(text) {
  const count = Array.from(text).length
  const warning = count > 3000 ? ' OVER LIMIT. Move finished items to log.md and condense current notes.' : ''
  return 'notes.md ' + count + '/3000 characters.' + warning
}

// Slice at the original separator. Parsing and printing tasks would lose whitespace,
// mixed line endings, unknown fields and the presence or absence of a final newline.
function splitLegacy(text) {
  const eol = text.match(/\r?\n/)?.[0] ?? '\n'
  const opening = /^\s*---[ \t]*(?:\r?\n|$)/.exec(text)
  const rest = text.slice(opening?.[0].length ?? 0)
  const tag = /^\s*\[notes\][ \t]*/i.exec(rest)
  let tasks = text
  let body = ''
  if (tag) {
    const content = rest.slice(tag[0].length)
    const end = /^[ \t]*---[ \t]*\r?$/m.exec(content)
    body = content.slice(0, end?.index)
    tasks = end ? content.slice(end.index) : '---' + eol
  }
  if (/^[ \t]*---[ \t]*\s*\[notes\]/im.test(tasks)) {
    throw new QueueError('unexpected extra or misplaced [notes] block. Review queue.md before migrating.')
  }
  return { queue: QUEUE_HEADING + eol + eol + tasks, notes: NOTES_HEADING + eol + eol + body }
}

export function notes(root, action, opts) {
  const dir = queueDir(root)
  const file = path.join(dir, 'notes.md')
  assertLocal(root, file)
  if (action === 'check') return sizeReport(fs.readFileSync(file, 'utf8'))
  if (action !== 'migrate') throw new QueueError('expected notes migrate or notes check')
  if (!opts.lease) throw new QueueError('notes migration requires --lease')
  return serialized(root, () => {
    assertOwner(root, opts)
    const queue = path.join(dir, 'queue.md')
    const backup = queue + '.bak'
    assertLocal(root, queue)
    assertLocal(root, backup)
    const original = fs.readFileSync(queue)
    const text = original.toString('utf8')
    const current = exists(file) ? fs.readFileSync(file, 'utf8') : null
    const legacy = text.split(/\r?\n/, 1)[0].trim() !== QUEUE_HEADING
    if (!legacy && current !== null) return sizeReport(current)
    if (!original.equals(Buffer.from(text))) throw new QueueError('queue.md must be UTF-8')
    if (gitOk(['ls-files', '--', queue, file, backup], root)) throw new QueueError('cannot migrate tracked queue files')
    const next = legacy ? splitLegacy(text) : { notes: NOTES_HEADING + '\n\n' }
    if (current !== null && current !== next.notes && current.trim() !== NOTES_HEADING) {
      throw new QueueError('notes.md already contains different notes. Reconcile the files before migrating.')
    }
    // A retry after interruption may reuse only an identical backup and notes.
    if (legacy) {
      if (!exists(backup)) fs.writeFileSync(backup, original, { flag: 'wx' })
      else if (!fs.readFileSync(backup).equals(original)) throw new QueueError('queue.md.bak already contains a different queue')
    }
    if (current !== next.notes) atomicWrite(file, next.notes)
    if (legacy) atomicWrite(queue, next.queue)
    return [legacy ? 'MIGRATED queue.md (backup queue.md.bak)' : 'Created notes.md', sizeReport(next.notes)]
  })
}
