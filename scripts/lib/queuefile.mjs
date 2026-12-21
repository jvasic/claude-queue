// Reading .claude/queue/queue.md: tasks separated by "---" lines, the first line the title
// with an optional [tag], "> key: value" lines under it the coordinator's notes. The pane
// parses the same format in hooks/register.tsx.
import fs from 'node:fs'
import path from 'node:path'

import { QueueError, queueDir } from './repo.mjs'

export const QUEUE_HEADING = '# Task queue'
export const NOTES_HEADING = '# Coordinator notes'

export function parseQueue(text) {
  const found = []
  let block = []
  const flush = () => {
    const lines = block.map(l => l.trim()).filter(l => l !== '')
    block = []
    const head = lines.find(l => !l.startsWith('>'))
    if (head === undefined) return
    const m = /^\[([a-z ]+)\]\s*(.*)$/i.exec(head)
    const task = { title: m?.[2] ?? head, tag: m?.[1]?.toLowerCase() ?? '', notes: Object.create(null) }
    for (const line of lines.slice(lines.indexOf(head) + 1)) {
      const note = /^>\s*([a-z-]+):\s*(.*)$/i.exec(line)
      if (!note) break
      const key = note[1].toLowerCase()
      if (task.notes[key] && !['question','answer','done','remains'].includes(key)) task.invalid = 'duplicate ' + key
      task.notes[key] ??= []
      task.notes[key].push(note[2].trim())
      if (key === 'question') task.question = note[2].trim()
      if (key === 'answer') delete task.question
    }
    if (task.tag !== 'notes') found.push(task)
  }
  const lines = text.split(/\r?\n/)
  if (lines[0].trim() === QUEUE_HEADING) lines.shift()
  for (const line of lines) {
    if (line.trim() === '---') flush()
    else block.push(line)
  }
  flush()
  return found
}

export function readQueue(root, { optional = false, requireContent = false } = {}) {
  try {
    const text = fs.readFileSync(path.join(queueDir(root), 'queue.md'), 'utf8')
    if (requireContent && !text.trim()) throw new QueueError('empty queue file')
    return parseQueue(text)
  } catch (e) {
    if (optional && e.code === 'ENOENT') return []
    throw new QueueError('cannot read queue.md: ' + e.message)
  }
}

// The first value of a note, or undefined.
export function note(task, key) {
  return task.notes[key]?.[0]
}
