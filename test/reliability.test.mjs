import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { cleanup, cli, makeRepo, plainRepo, q, sh, writeQueue } from './helpers.mjs'
import { check as foresight } from '../scripts/lib/foresight.mjs'
import { parseQueue } from '../scripts/lib/queuefile.mjs'

function fixture(t, cfg = {}) {
  const root = makeRepo(cfg)
  t.after(() => cleanup(root))
  return root
}

function ok(root, ...args) {
  const result = cli(args, root)
  assert.equal(result.code, 0, result.out + result.err)
  return result.out
}

function commit(root, filename, contents) {
  fs.writeFileSync(path.join(root, filename), contents + '\n')
  sh(['add', filename], root)
  sh(['commit', '-qm', contents], root)
}

test('foreign folders, locked worktrees, false discard, missing resumes and stale reviews are preserved', t => {
  const root = fixture(t)
  const wt = path.join(root,'.claude','worktrees','queue-a')
  fs.mkdirSync(wt, { recursive: true })
  const personal = path.join(wt, 'personal.txt')
  fs.writeFileSync(personal, 'mine')
  for (const action of ['create', 'remove', 'link']) assert.equal(cli(['worktree',action,'--slug','a'],root).code,1)
  assert.equal(fs.readFileSync(personal,'utf8'),'mine')
  assert.equal(cli(['worktree','create','--slug','b','--resume'],root).code,1)
  ok(root, 'worktree','create','--slug','b')
  const b = path.join(path.dirname(wt),'queue-b')
  const file = path.join(b, 'new.txt')
  fs.writeFileSync(file, 'uncommitted')
  for (const args of [['--discard=false'],['--discard','false'],['--typo']]) {
    assert.equal(cli(['worktree','remove','--slug','b', ...args],root).code,1)
    assert.equal(fs.readFileSync(file,'utf8'),'uncommitted')
  }
  sh(['worktree','lock',b],root)
  assert.equal(cli(['worktree','remove','--slug','b','--discard'],root).code,1)
  assert.ok(fs.existsSync(file))
  sh(['worktree','unlock',b],root)
  sh(['switch','-c','other'],b)
  assert.equal(cli(['worktree','remove','--slug','b','--discard'],root).code,1)
  const review = ['worktree','create','--kind','review','--slug','a','--base','main']
  ok(root,...review)
  commit(root,'next.txt','new tip')
  assert.equal(cli(review,root).code,1)
  assert.equal(sh(['branch','--show-current'],root),'main')
  assert.equal(sh(['status','--porcelain'],root),'')
})

test('tracked or ambiguous legacy folders survive initialization', t => {
  const root = plainRepo()
  t.after(() => cleanup(root))
  const dir = path.join(root,'claude-queue')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir,'config.json'),'{}')
  assert.equal(cli(['init'],root).code,1)
  commit(root,'claude-queue/queue.md','---')
  assert.equal(cli(['init'],root).code,1)
  assert.ok(fs.existsSync(path.join(dir,'config.json')))
  assert.equal(fs.existsSync(q(root)),false)
})

test('file arguments stay literal and changed-line errors with spaces fail', t => {
  const root = fixture(t, { checks: { changed: [
    { name:'lint', when:['*.js'], changed_lines_only:true, run:['node','lint.cjs','{files}'] },
  ] } })
  commit(root,'lint.cjs',"console.log(process.argv[2]+':1: finding');process.exit(1)")
  const file = 'space & name.js'
  commit(root,file,'before')
  fs.writeFileSync(path.join(root,file),'after\n')
  const r = cli(['check','--worktree',root],root)
  assert.equal(r.code,1)
  assert.match(r.out,/1 on changed lines/)
  assert.match(r.out,/space & name.js:1:/)
  assert.match(cli(['check','--worktree',root,'--full'],root).out,/RESULT INCOMPLETE/)
})

test('ownership survives delayed release and task permissions stay separate', t => {
  const root = fixture(t)
  const session = (id, ...args) => cli(args, root, undefined, {CLAUDE_CODE_SESSION_ID:id})
  const first = session('a','lock','acquire').out.split(' ')[1]
  for (const op of ['refresh','release']) assert.equal(session('b','lock',op).code,1)
  fs.utimesSync(q(root,'.running'),new Date(0),new Date(0))
  assert.equal(session('b','lock','acquire').code,0)
  assert.equal(session('a','lock','release','--lease',first).code,1)
  assert.equal(fs.readFileSync(q(root,'.runner-session'),'utf8').trim(),'b')
  const folder = path.join(root,'docs')
  fs.mkdirSync(folder)
  const input = {session_id:'b',agent_type:'task-queue:queue-worker',agent_id:'worker1',cwd:root}
  const call = (tool_name,tool_input) => cli(['hook','pre-tool-use'],root,JSON.stringify({...input,tool_name,tool_input})).out
  const write = file_path => call('Write',{file_path})
  writeQueue(root,['[running] Help','> id: Q1','> agent: worker1','Prompt follows','> free: example'])
  assert.match(write(path.join(folder,'test.md')),/deny/)
  assert.equal(session('b','bind','--agent','worker1','--id','Q1','--no-worktree','--folder',folder).code,0)
  assert.equal(write(path.join(folder,'test.md')),'')
  assert.match(write(path.join(root,'README.md')),/deny/)
  assert.match(call('Bash',{command:'git push'}),/deny/)
  assert.match(call('Bash',{command:'git add README.md'}),/deny/)
  assert.equal(session('b','bind','--agent','worker1','--id','Q1','--no-worktree').code,0)
  assert.match(write(path.join(folder,'test.md')),/deny/)
  assert.equal(write(q(root,'research','report.md')),'')
  assert.equal(fs.existsSync(path.join(root,'.claude','worktrees')),false)
})

test('metadata ends at the prompt and unanswered decisions remain blocking', () => {
  const [t] = parseQueue('---\r\n[paused] Example\r\n> ID: Q1\r\n> question: Open?\r\nPrompt\r\n> answer: example\r\n> free: no\r\n| ---\r\n')
  assert.equal(t.notes.id[0],'Q1')
  assert.equal(t.question,'Open?')
  assert.equal(t.notes.free,undefined)
})

test('Foresight refuses stale or missing readings and enforces rounds, items and the first valid baseline', t => {
  const root = fixture(t,{ foresight:'build',foresight_hours:'',foresight_max_rounds:2,foresight_max_items:1 })
  const nowMs = Date.now() + 7200000
  ok(root,'lock','acquire','--session','owner')
  const step = (action,items) => foresight(root,{session:'owner',action,items,nowMs,cpu:()=>0,memFree:()=>95})
  const sample = (p, age=0) => fs.writeFileSync(q(root,'.usage'),JSON.stringify({at:new Date(nowMs-age),rateLimits:[
    {kind:'seven_day',percentUsed:p,resetsAt:new Date(nowMs+86400000)}]}))
  assert.equal(step('check').code,3)
  writeQueue(root,['[notes] Quiet'])
  assert.equal(step('check').code,3)
  sample(4,800000)
  assert.equal(step('check').code,3)
  sample(5)
  assert.equal(step('begin').code,0)
  sample(10)
  assert.equal(step('reserve',1).code,3)
  assert.match(step('check').lines.join(' '),/5.0% spent/)
  sample(6)
  assert.equal(step('reserve',1).code,0)
  assert.equal(step('begin').code,3)
})

test('squash handles an early conflict, failed checks retain sources, only a verified tip is published', t => {
  const root = fixture(t,{ checks:{full:[{name:'suite',run:['node','-e','process.exit(1)']}]}})
  sh(['switch','-c','queue/one'],root)
  commit(root,'README.md','first')
  commit(root,'needed.txt','second')
  sh(['switch','main'],root)
  commit(root,'README.md','target')
  const main = sh(['rev-parse','HEAD'],root)
  writeQueue(root,['[done] One','> id: Q1','> branch: queue/one'],
    ['[paused] Later','> id: Q2','> branch: queue/two'],
    ['[done] Idea','> id: Q3','> foresight: yesterday','> branch: queue/foresight-idea'])
  const args = ['--target','batch/test']
  const plan = ok(root,'merge','plan',...args)
  assert.match(plan,/SKIP queue\/two/)
  assert.match(plan,/unaccepted Foresight/)
  const out = ok(root,'merge','start',...args)
  const id = /ROUND (.+)/.exec(out)[1]
  const wt = /WORKTREE (.+)/.exec(out)[1]
  assert.equal(cli(['merge','start',...args],root).code,1)
  const run = ['--run',id]
  assert.match(ok(root,'merge','next',...run),/CONFLICT/)
  assert.ok(fs.existsSync(path.join(wt,'needed.txt')))
  fs.writeFileSync(path.join(wt,'README.md'),'resolved\n')
  sh(['add','README.md'],wt)
  assert.match(ok(root,'merge','continue',...run),/APPLIED/)
  const check = () => /background: (full-[\d-]+)/.exec(cli(['check','--worktree',wt,'--full'],root).out)[1]
  assert.equal(cli(['merge','finish',...run,'--check',check()],root).code,1)
  assert.equal(sh(['branch','--list','batch/test'],root),'')
  assert.match(ok(root,'doctor'),/inspect queue-integration/)
  ok(root,'config','set','checks.full',JSON.stringify([{name:'suite',run:['node','-e','process.exit(0)']}]))
  assert.match(ok(root,'merge','finish',...run,'--check',check()),/VERIFIED/)
  assert.equal(sh(['show','batch/test:needed.txt'],root),'second')
  assert.equal(sh(['show','queue/one:README.md'],root),'first')
  assert.equal(sh(['rev-parse','main'],root),main)
  assert.match(ok(root,'preview','batch/test'),/FULL PASS/)
  assert.match(ok(root,'merge','plan',...args),/already applied/)
  assert.equal(fs.existsSync(wt),false)
})

test('Foresight suggests without building and a reserved build enforces allowed folders', t => {
  const root = fixture(t,{foresight:'suggest',foresight_hours:'',foresight_idle_minutes:5,
    foresight_max_items:2,foresight_max_rounds:2,foresight_areas:['src/']})
  ok(root,'lock','acquire','--session','owner')
  const past = new Date(Date.now()-3600000)
  fs.utimesSync(q(root,'.runner-session'),past,past)
  fs.writeFileSync(q(root,'.usage'),JSON.stringify({at:new Date(),rateLimits:[
    {kind:'seven_day',percentUsed:10,resetsAt:new Date(Date.now()+86400000)}]}))
  writeQueue(root,['[notes] Coordinator'])
  const step = action => foresight(root,{ action,items:1,session:'owner',cpu:()=>1,memFree:()=>75 })
  assert.equal(step('begin').code,0)
  assert.equal(step('reserve').code,3)
  ok(root,'config','set','foresight','build')
  const begin = step('begin')
  assert.equal(begin.code,0)
  const night = begin.lines[0].split(' ')[2].replace(',','')
  assert.equal(step('reserve').code,0)
  const entry = ['[running] Idea','> id: Q3','> role: worker','> slug: foresight-test','> agent: x','> branch: queue/foresight-test','> foresight: '+night]
  writeQueue(root,entry)
  const bind = ['bind','--session','owner','--agent','x','--id','Q3']
  assert.equal(cli([...bind,'--push'],root).code,1)
  ok(root,...bind)
  ok(root,...bind)
  ok(root,'worktree','create','--slug','foresight-test','--id','Q3')
  const wt = path.join(root,'.claude','worktrees','queue-foresight-test')
  assert.throws(() => commit(wt,'README.md','outside'),/outside allowed Foresight/)
  sh(['restore','--staged','README.md'],wt)
  fs.mkdirSync(path.join(wt,'src'))
  commit(wt,'src/ok.txt','in scope')
  writeQueue(root,entry,entry.map(l=>l.replace('Q3','Q4').replace('agent: x','agent: y')))
  assert.equal(cli(['bind','--session','owner','--agent','y','--id','Q4'],root).code,1)
})

test('a terminated suite and a missing queue surface diagnostic results without modifying state', t => {
  const root = fixture(t)
  fs.mkdirSync(q(root,'runs'))
  fs.writeFileSync(q(root,'runs','old.json'),JSON.stringify({pid:2147483647}))
  fs.writeFileSync(q(root,'runs','old.log'),'partial')
  const before = fs.readdirSync(q(root))
  const report = ok(root,'doctor')
  assert.match(report,/INTERRUPTED/)
  assert.match(report,/cannot read queue.md/)
  assert.deepEqual(fs.readdirSync(q(root)),before)
  const result = cli(['check','--wait','old'],root)
  assert.equal(result.code,1)
  assert.match(result.out,/RESULT INTERRUPTED/)
})

test('settings hide environment values and linked imports are checked at their real path', t => {
  const root = fixture(t,{check_env:{API_TOKEN:'private-value'},worktree_links:['node_modules'],
    import_checks:[{name:'import',run:['node','-e','console.log("node_modules/pkg")']}]})
  assert.doesNotMatch(ok(root,'config','show'),/private-value/)
  assert.doesNotMatch(ok(root,'config','get','check_env.API_TOKEN'),/private-value/)
  fs.mkdirSync(path.join(root,'node_modules','pkg'),{recursive:true})
  ok(root,'worktree','create','--slug','linked')
  const wt = path.join(root,'.claude','worktrees','queue-linked')
  const result = cli(['check','--worktree',wt],root)
  assert.equal(result.code,1)
  assert.match(result.out,/IMPORTS RESOLVE OUTSIDE/)
  writeQueue(root,['[running] Linked','> branch: queue/linked','> agent: a'])
  const write = cli(['hook','pre-tool-use'],root,JSON.stringify({session_id:'s',cwd:root,agent_id:'a',
    tool_name:'Write',tool_input:{file_path:path.join(wt,'node_modules','pkg','x.js')}}))
  assert.match(write.out,/deny/)
})

test('a second checkout is an opt-in folder, never managed by worktree cleanup', t => {
  const root = fixture(t)
  const external = plainRepo()
  t.after(() => cleanup(external))
  const env = {CLAUDE_CODE_SESSION_ID:'coordinator',TEMP:path.join(root,'tmp'),TMP:path.join(root,'tmp'),TMPDIR:path.join(root,'tmp')}
  const call = (...args) => cli(args,root,undefined,env)
  assert.equal(call('lock','acquire').code,0)
  writeQueue(root,['[running] Cross project','> id: Q123','> agent: x','> slug: cross','> branch: queue/cross'])
  const bind = ['bind','--id','Q123','--agent','x']
  const ask = (tool_name,tool_input) => cli(['hook','pre-tool-use'],root,JSON.stringify({
    cwd:root,session_id:'coordinator',agent_type:'task-queue:queue-worker',agent_id:'x',tool_name,tool_input
  }),env).out
  const edit = () => ask('Edit',{file_path:path.join(external,'README.md')})
  assert.equal(call(...bind).code,0)
  assert.match(edit(),/deny/)
  assert.equal(call(...bind,'--folder',external).code,0)
  assert.equal(edit(),'')
  assert.equal(ask('Bash',{command:'node queue.mjs worktree create --slug cross --id Q123'}),'')
  assert.match(ask('Bash',{command:'node queue.mjs worktree remove --slug other'}),/deny/)
  assert.match(ask('Bash',{command:'node queue.mjs lock release'}),/deny/)
  assert.equal(call('worktree','create','--slug','cross','--id','Q123').code,0)
  assert.equal(call('worktree','remove','--slug','cross').code,0)
  assert.equal(sh(['status','--porcelain'],external),'')
  assert.ok(fs.existsSync(path.join(external,'README.md')))
})
