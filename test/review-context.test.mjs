import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'

import { partition } from '../scripts/lib/review.mjs'
import { cleanup, cli, makeRepo, q, sh, writeQueue } from './helpers.mjs'

const repos = []
after(() => repos.forEach(cleanup))

function repo(config = {}) {
  const root = makeRepo(config)
  repos.push(root)
  return root
}

const lines = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n'

// A batch branch with changes in two folders, a lock file and a binary file.
function batchRepo() {
  const root = repo({ branch_prefix: 'queue/' })
  sh(['checkout', '-q', '-b', 'batch/billing'], root)
  for (const [file, n] of [['api/a.js', 100], ['api/b.js', 20], ['web/c.js', 60], ['web/d.js', 50], ['web/e.js', 10]]) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), lines(n))
  }
  fs.writeFileSync(path.join(root, 'package-lock.json'), lines(500))
  fs.writeFileSync(path.join(root, 'logo.png'), Buffer.from([0, 1, 2, 0, 255, 0]))
  sh(['add', '-A'], root)
  sh(['commit', '-q', '-m', 'batch'], root)
  sh(['checkout', '-q', 'main'], root)
  return root
}

test('partition: parts of similar size, in path order, never empty', () => {
  const f = (file, n) => ({ file, lines: n })
  const files = [f('a', 100), f('b', 20), f('c', 60), f('d', 50), f('e', 10)]
  assert.deepEqual(partition(files, 2).map(p => p.map(x => x.file)), [['a', 'b'], ['c', 'd', 'e']])
  assert.equal(partition(files, 9).length, 5, 'no more parts than files')
  assert.ok(partition(files, 4).every(p => p.length > 0))
  assert.equal(partition(files, 1).length, 1)
  assert.equal(partition([f('big', 1000), f('x', 1), f('y', 1)], 3).length, 3, 'a big first file still leaves a part for each of the rest')
})

test('review split: divides a batch, skips generated and binary files', () => {
  const root = batchRepo()
  const r = cli(['review', 'split', '--target', 'batch/billing', '--parts', '2'], root)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /^BASE \w+ \(main\) TARGET batch\/billing: 5 files, \+240 -0/)
  assert.match(r.out, /PART 1 \(\+120 -0, 2 files\): api\/a\.js, api\/b\.js/)
  assert.match(r.out, /PART 2 \(\+120 -0, 3 files\): web\/c\.js, web\/d\.js, web\/e\.js/)
  assert.match(r.out, /SKIPPED generated or binary: (logo\.png, package-lock\.json|package-lock\.json, logo\.png)/)
  assert.equal(cli(['review', 'split', '--target', 'nope'], root).code, 1)
  assert.equal(cli(['review', 'split', '--target', 'batch/billing', '--parts', '0'], root).code, 1)
  assert.match(cli(['review', 'split', '--target', 'main'], root).out, /NOTHING to review/)
})

test('review worktree: detached at the target, linked, removed without touching branches', () => {
  const root = batchRepo()
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'main pkg')
  fs.writeFileSync(q(root, 'config.json'), JSON.stringify({ base_branch: 'main', worktree_links: ['node_modules'] }))
  const made = cli(['worktree', 'create', '--kind', 'review', '--slug', 'review-billing-qa', '--base', 'batch/billing'], root)
  assert.equal(made.code, 0, made.out)
  const wt = path.join(root, '.claude', 'worktrees', 'review-review-billing-qa')
  assert.match(made.out, /CREATED .*detached/)
  assert.ok(fs.existsSync(path.join(wt, 'api', 'a.js')))
  assert.equal(fs.readFileSync(path.join(wt, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'main pkg')
  assert.equal(sh(['branch', '--list', 'queue/*'], root), '', 'no branch made')
  assert.equal(cli(['worktree', 'create', '--kind', 'review', '--slug', 'x'], root).code, 1, 'needs --base')
  const gone = cli(['worktree', 'remove', '--kind', 'review', '--slug', 'review-billing-qa', '--discard'], root)
  assert.equal(gone.code, 0, gone.out)
  assert.match(gone.out, /REMOVED .*no branch/)
  assert.equal(fs.existsSync(wt), false)
  assert.equal(fs.readFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'main pkg')
  assert.ok(sh(['rev-parse', 'batch/billing'], root))
})

const fakeTemp = root => path.join(path.dirname(root), `${path.basename(root)}-tmp`)

function ask(root, input) {
  const t = fakeTemp(root)
  const r = cli(['hook', 'pre-tool-use'], root, JSON.stringify({ session_id: 's', cwd: root, ...input }), { TEMP: t, TMP: t, TMPDIR: t })
  if (r.out === '') return 'allow'
  return JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason
}

test('safety: a reviewer writes only in its review worktree, a contract writer in contracts/', () => {
  const root = repo({ branch_prefix: 'queue/' })
  writeQueue(
    root,
    ['[running] Review batch/billing: app', '> review: batch/billing', '> slug: review-billing-app', '> agent: r1', 'Use the app.'],
    ['[running] Contract: billing v2', '> contract: billing-v2', '> agent: c1', 'Write it.'],
    ['[running] Billing v2: invoices table', '> contract: billing-v2 T2', '> branch: queue/billing-v2-invoices', '> agent: w1', 'Build it.'],
  )
  const write = (agent, file) => ask(root, { agent_id: agent, tool_name: 'Write', tool_input: { file_path: file } })
  const reviewWt = path.join(root, '.claude', 'worktrees', 'review-review-billing-app')
  const contracts = q(root, 'contracts', 'billing-v2.md')
  assert.equal(write('r1', path.join(reviewWt, 'out.txt')), 'allow')
  assert.equal(write('r1', q(root, 'research', 'review-billing-app', 'shot.png')), 'allow')
  assert.match(write('r1', path.join(root, 'src.js')), /outside your worktree/)
  assert.match(write('r1', contracts), /outside your worktree/)
  assert.equal(write('c1', contracts), 'allow')
  assert.match(write('c1', path.join(root, 'src.js')), /outside your worktree/)
  assert.match(write('w1', contracts), /outside your worktree/, 'a contract task with a branch writes only in its worktree')
  assert.match(ask(root, { agent_id: 'r1', tool_name: 'Bash', tool_input: { command: 'git push' } }), /never push/)
})

test('config: master_context, models.contract and models.review', () => {
  const root = repo({})
  const show = cli(['config', 'show'], root).out
  assert.match(show, /master_context = \(not set: the coordinator asks after the first task\)/)
  assert.match(show, /models\.contract = "opus"/)
  assert.match(show, /models\.review = "haiku"/)
  assert.equal(cli(['config', 'set', 'master_context', 'none'], root).code, 0)
  assert.match(cli(['config', 'show'], root).out, /master_context = none \(not used\)/)
  const missing = cli(['config', 'set', 'master_context', 'no/such/folder'], root)
  assert.equal(missing.code, 1)
  assert.match(missing.out, /no file or folder/)
  fs.mkdirSync(path.join(root, 'company'))
  assert.equal(cli(['config', 'set', 'master_context', 'company'], root).code, 0)
  assert.equal(cli(['config', 'set', 'models.review', 'sonnet'], root).code, 0)
  const raw = JSON.parse(fs.readFileSync(q(root, 'config.json'), 'utf8'))
  assert.equal(raw.master_context, 'company')
  assert.deepEqual(raw.models, { review: 'sonnet' })
  assert.equal(cli(['config', 'get', 'models.merge'], root).out, '"opus"', 'defaults kept for the other models')
})
