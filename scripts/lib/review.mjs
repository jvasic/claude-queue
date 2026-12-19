// review split: divides the changes of a branch into parts of similar size for a review swarm,
// one part per code reviewer. Files stay in path order, so a folder's files mostly land in the
// same part, and a part is cut where the running total passes its share. Generated files
// (lock files, minified and built output) and binary files are listed apart and not reviewed.
import { loadConfig } from './config.mjs'
import { QueueError, commitAt, git } from './repo.mjs'

const GENERATED = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|uv\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/,
  /\.min\.(js|css)$/,
  /\.map$/,
  /(^|\/)(dist|build|out|coverage|__snapshots__)\//,
  /\.snap$/,
]

export function isGenerated(file) {
  return GENERATED.some(re => re.test(file))
}

// files: [{ file, lines }] in path order. Returns up to n parts, none empty.
export function partition(files, n) {
  const total = files.reduce((s, f) => s + f.lines, 0)
  const count = Math.max(1, Math.min(n, files.length))
  const parts = []
  let current = []
  let done = 0
  for (const [i, f] of files.entries()) {
    current.push(f)
    done += f.lines
    const left = files.length - i - 1
    const partsLeft = count - parts.length - 1
    const share = (total * (parts.length + 1)) / count
    if (partsLeft > 0 && (done >= share || left === partsLeft)) {
      parts.push(current)
      current = []
    }
  }
  if (current.length > 0) parts.push(current)
  return parts
}

export function split(root, { target, base, parts = 1, includeGenerated = false }) {
  if (!target) throw new QueueError('review split needs --target <branch or commit>')
  if (!Number.isInteger(parts) || parts < 1 || parts > 20) throw new QueueError('--parts: a whole number from 1 to 20')
  const cfg = loadConfig(root)
  if (git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${target}^{commit}`], root).code !== 0) {
    throw new QueueError(`no branch or commit ${target}`)
  }
  const from = base || cfg.base_branch
  const tip = commitAt(root, target)
  const mb = git(['merge-base', commitAt(root, from), tip], root)
  if (mb.code !== 0) throw new QueueError(`no common commit of ${from} and ${target}`)
  const r = git(['-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '--no-renames', `${mb.out}..${tip}`, '--'], root)
  if (r.code !== 0) throw new QueueError(`git diff: ${r.err || r.out}`)
  const files = []
  const skipped = []
  let added = 0
  let deleted = 0
  for (const line of r.out.split('\0').filter(Boolean)) {
    const [a, d, ...name] = line.split('\t')
    const file = name.join('\t')
    if (a === '-' || (!includeGenerated && isGenerated(file))) {
      skipped.push(file)
      continue
    }
    added += Number(a)
    deleted += Number(d)
    files.push({ file, lines: Number(a) + Number(d), a: Number(a), d: Number(d) })
  }
  files.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0))
  const lines = [`BASE ${mb.out} (${from}) TARGET ${target}: ${files.length} files, +${added} -${deleted}`]
  lines.push('PIN ' + tip)
  if (files.length === 0) lines.push('NOTHING to review')
  for (const [i, p] of partition(files, parts).entries()) {
    const a = p.reduce((s, f) => s + f.a, 0)
    const d = p.reduce((s, f) => s + f.d, 0)
    lines.push(`PART ${i + 1} (+${a} -${d}, ${p.length} file${p.length === 1 ? '' : 's'}): ${p.map(f => f.file).join(', ')}`)
  }
  if (skipped.length > 0) lines.push(`SKIPPED generated or binary: ${skipped.join(', ')}`)
  return { lines, code: 0 }
}
