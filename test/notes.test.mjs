import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { parseQueue } from '../scripts/lib/queuefile.mjs'
import { cleanup, cli, makeRepo, q } from './helpers.mjs'

function fixture(t, text) {
  const root = makeRepo()
  t.after(() => cleanup(root))
  fs.writeFileSync(q(root, 'queue.md'), text)
  const lock = cli(['lock', 'acquire', '--session', 'test'], root)
  assert.equal(lock.code, 0, lock.out)
  const lease = lock.out.split(' ')[1]
  return {
    root, read: name => fs.readFileSync(q(root, name)),
    migrate: (id = lease) => cli(['notes', 'migrate', '--session', 'test', '--lease', id], root),
  }
}

test('queue heading is skipped only at the top, legacy notes are still ignored', () => {
  assert.deepEqual(parseQueue('# Task queue\n\n---\n'), [])
  for (const prefix of ['# Task queue\r\n\r\n', '---\n[notes] Read first\n']) {
    const tasks = parseQueue(prefix + '---\n# Task queue\n---\n[held] Later')
    assert.deepEqual(tasks.map(t => t.title), ['# Task queue', 'Later'])
  }
})

test('large legacy notes migrate once under the lease, preserving every task byte', t => {
  const body = 'Resume\r\n' + 'x'.repeat(18927) + '\r\nNext ID Q9\r\n'
  const tasks = '---\r\n[held] Résumé  \r\n> id: Q8\nPrompt:\n| ---\n---\nUnchanged 🚀\t'
  const original = Buffer.from('\ufeff---\r\n[notes] ' + body + tasks)
  const { root, read, migrate } = fixture(t, original)
  assert.equal(migrate('wrong').code, 1)
  assert.equal(fs.existsSync(q(root, 'queue.md.bak')), false)
  const result = migrate()
  assert.equal(result.code, 0, result.out + result.err)
  assert.match(result.out, /MIGRATED.*\s+notes.md .*OVER LIMIT/)
  assert.deepEqual(read('queue.md.bak'), original)
  assert.deepEqual(read('queue.md'), Buffer.from('# Task queue\r\n\r\n' + tasks))
  assert.equal(read('notes.md').toString(), '# Coordinator notes\r\n\r\n' + body)
  assert.deepEqual(parseQueue(read('queue.md').toString()), parseQueue(original.toString()))
  const edited = '# Coordinator notes\n\nNext ID Q9\n'
  fs.writeFileSync(q(root, 'notes.md'), edited)
  const again = migrate()
  assert.equal(again.code, 0, again.out)
  assert.doesNotMatch(again.out, /MIGRATED|OVER LIMIT/)
  assert.deepEqual(read('queue.md.bak'), original)
  assert.equal(read('notes.md').toString(), edited)
  assert.equal(cli(['notes', 'check'], root).out, 'notes.md ' + edited.length + '/3000 characters.')
})

test('a legacy queue without inline notes keeps its first task', t => {
  const tasks = '---\nFirst\n---\n'
  const { read, migrate } = fixture(t, tasks)
  assert.equal(migrate().code, 0)
  assert.equal(read('queue.md').toString(), '# Task queue\n\n' + tasks)
  assert.equal(read('notes.md').toString(), '# Coordinator notes\n\n')
})

test('conflicts never overwrite notes, a backup or the original queue', t => {
  const old = '---\n[notes] Previous\n---\n'
  const { root, read, migrate } = fixture(t, old)
  fs.writeFileSync(q(root, 'notes.md'), '# Coordinator notes\n\nOther')
  assert.match(migrate().out, /different notes/)
  assert.equal(read('notes.md').toString(), '# Coordinator notes\n\nOther')
  fs.writeFileSync(q(root, 'notes.md'), '# Coordinator notes\n\n')
  fs.writeFileSync(q(root, 'queue.md.bak'), 'older')
  assert.match(migrate().out, /different queue/)
  assert.equal(read('queue.md.bak').toString(), 'older')
  assert.equal(read('queue.md').toString(), old)
  fs.writeFileSync(q(root, 'queue.md.bak'), old)
  assert.equal(migrate().code, 0)
  assert.deepEqual(parseQueue(read('queue.md').toString()), [])
})
