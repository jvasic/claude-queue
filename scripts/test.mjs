// Expand the test list without relying on shell globbing (Windows, Node 18).
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = fs.readdirSync('test').filter(name => name.endsWith('.test.mjs')).sort()
if (!files.length) throw new Error('No tests found')
const result = spawnSync(process.execPath, ['--test', ...files.map(name => 'test/' + name)], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
