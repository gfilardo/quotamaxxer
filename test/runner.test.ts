import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { defaults, git, within } from '../src/core.ts'
import { parseTasks, preview } from '../src/discovery.ts'

const cli = resolve('quotamaxxer')
const first = { source: 'TODO.md', title: 'Fix sorting', detail: 'Preserve stable order', priority: 1, risk: 'low', effort: 'S' }
function project(repo: string) {
  fs.mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q')
  fs.writeFileSync(join(repo, 'TODO.md'), '- [ ] Fix sorting\n- [x] old')
  fs.writeFileSync(join(repo, 'sort.ts'), '// FIXME use stable sorting')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
}
function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'qm-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'state'), repo = join(root, 'code', 'demo')
  fs.mkdirSync(home); project(repo)
  const env = { ...process.env, QM_HOME: home }
  const agent = join(root, 'fake.cjs')
  fs.writeFileSync(agent, `
    const fs=require('fs'),p=process.argv.at(-1),mode=process.argv[2],home=process.env.QM_HOME
    if(p.startsWith('Review this'))console.log('Independent assessment by '+mode)
    else if(p.startsWith('Analyze')){
      if(!p.includes('changes'))process.exit(2)
      fs.appendFileSync(home+'/calls','s')
      console.log(fs.readFileSync(home+'/response','utf8'))
    }else{
      fs.writeFileSync('partial','saved')
      if(mode==='ask'){console.log('I need your approval to run npm test.');process.exit(0)}
      if(mode==='slow')setInterval(()=>{},1000)
      else if(mode==='limit'){console.error('quota exceeded');process.exit(1)}
      else if(mode==='fail'){process.exit(2)}
      else {fs.writeFileSync('result','done');console.log('Tests passed')}
    }`)
  function response(tasks: object[]) { fs.writeFileSync(join(home, 'response'), JSON.stringify({ tasks })) }
  function configure(modes: string[], extra = {}) {
    const providers = Object.fromEntries(modes.map(m => [m, [process.execPath, agent, m]]))
    fs.writeFileSync(join(home, 'config.json'), JSON.stringify({ providers, roots: [join(root, 'code')], notify: false, ...extra }))
  }
  function call(...args: string[]) {
    const r = spawnSync(cli, args, { env, encoding: 'utf8', timeout: 15000 })
    assert.equal(r.status, 0, r.stderr + ' ' + r.stdout)
    return r.stdout
  }
  configure(['fake']); response([first])
  return { call, env, repo, home, configure, response }
}

test('night, day and all-day schedules', () => {
  for (const time of ['23:00', '00:01', '06:59']) assert(within(defaults, time))
  assert(!within(defaults, '07:00'))
  assert(!within(defaults, '22:59'))
  assert(within({ ...defaults, start: '08:00', end: '11:00' }, '09:00'))
  assert(within({ ...defaults, start: '07:00' }, '14:00'))
})
test('validate evidence, deduplicate titles and reject dependency cycles', () => {
  const docs = [{ path: 'TODO.md', local: false, text: '- [ ] Fix sorting\n- [x] Done\n- not a task' }]
  const parse = (tasks: object[]) => parseTasks(JSON.stringify({ tasks }), 'repo', docs)
  assert.equal(parse([first, first]).length, 1)
  assert.throws(() => parse([{ ...first, source: 'fake' }]))
  assert.throws(() => parse([{ ...first, dependsOn: [first.title] }]))
  assert.equal(preview('repo', docs).length, 1)
})
test('doctor and local preview do not start providers', t => {
  const f = fixture(t)
  assert.match(f.call('doctor'), /FOUND +fake/)
  assert.match(f.call('scan', '--local'), /Fix sorting/)
  assert(!fs.existsSync(join(f.home, 'calls')))
})
test('Git parent and child, cache, incremental invalidation and review', t => {
  const f = fixture(t)
  project(join(f.repo, '..'))
  f.call('scan')
  assert.equal(fs.readFileSync(join(f.home, 'calls'), 'utf8'), 'ss')
  f.call('run', '--now')
  assert.equal(fs.readFileSync(join(f.home, 'calls'), 'utf8'), 'ss')
  assert.equal(f.call('review').match(/Tests passed/g)?.length, 2)
  assert.equal(git(f.repo, 'status', '--short'), '')
  fs.writeFileSync(join(f.repo, 'notes-improvements.md'), '- [ ] Something new')
  f.response([{ ...first, title: 'Something new', source: 'notes-improvements.md' }])
  f.call('scan')
  assert.equal(fs.readFileSync(join(f.home, 'calls'), 'utf8'), 'sss')
})
test('local proposal is held and approval enables work', t => {
  const f = fixture(t)
  fs.appendFileSync(join(f.repo, 'TODO.md'), '\n- [ ] Extra change')
  f.call('run', '--force')
  const id = f.call('backlog').split(' ')[0]
  assert.match(f.call('status'), /held/)
  f.call('approve', id)
  f.call('run', '--now')
  assert.match(f.call('review'), /Tests passed/)
})
test('dependencies wait for reviewed work to be marked merged', t => {
  const f = fixture(t)
  f.response([first, { ...first, title: 'Add sorting UI', dependsOn: [first.title], priority: 2 }])
  f.call('run', '--now')
  const result = f.call('backlog')
  assert.match(result, /queued/)
  f.call('done', result.split(' ')[0])
  f.call('run', '--now', '--backlog-only')
  assert.equal(f.call('review').match(/Tests passed/g)?.length, 2)
})
test('quota rotates to a different provider on the same worktree', t => {
  const f = fixture(t)
  f.configure(['fake', 'limit'])
  f.call('run', '--now')
  assert.match(f.call('status'), /limit cooldown/)
  assert.match(f.call('review'), /Tests passed/)
  assert.equal(fs.readdirSync(join(f.home, 'trees')).length, 1)
})
test('failed work can be retried', t => {
  const f = fixture(t)
  f.configure(['fail'])
  f.call('run', '--now')
  assert.match(f.call('backlog'), /failed/)
  f.call('retry', f.call('backlog').split(' ')[0])
  f.configure(['fake'])
  f.call('run', '--now')
  assert.match(f.call('review'), /Tests passed/)
})
test('pause, exclusive runner and resume with partial files', async t => {
  const f = fixture(t)
  f.configure(['slow'])
  f.call('scan')
  const id = f.call('backlog').split(' ')[0]
  const proc = spawn(cli, ['run', '--now'], { env: f.env })
  const finished = once(proc, 'exit')
  try {
    const part = join(f.home, 'trees', id, 'partial')
    for (let i = 0; i < 100 && !fs.existsSync(part); i++)await delay(50)
    assert(fs.existsSync(part))
    const busy = spawnSync(cli, ['run', '--now'], { env: f.env, encoding: 'utf8', timeout: 3000 })
    assert.match(busy.stderr, /Already running/)
    f.call('pause')
    await finished
    assert.match(f.call('status'), /paused/)
    f.configure(['fake'])
    f.call('resume'); f.call('run', '--now')
    assert.match(f.call('review'), /partial/)
    assert.equal(fs.readdirSync(join(f.home, 'trees')).length, 1)
  } finally { if (proc.exitCode === null) proc.kill() }
})
test('staged edits remain on hold', t => {
  const f = fixture(t)
  fs.appendFileSync(join(f.repo, 'TODO.md'), '\n- [ ] New task')
  git(f.repo, 'add', 'TODO.md')
  assert.match(f.call('scan'), /held/)
})
test('invalid AI result preserves prior backlog and prevents execution', t => {
  const f = fixture(t)
  f.call('scan')
  f.response([{ ...first, source: 'invented.md' }])
  fs.appendFileSync(join(f.repo, 'TODO.md'), '\n- [ ] Update')
  const result = spawnSync(cli, ['run', '--now'], { env: f.env, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Unknown source/)
  assert.match(f.call('backlog'), /queued/)
  assert(!fs.existsSync(join(f.home, 'trees')))
})
test('legacy state imports once, including cooldowns', t => {
  const f = fixture(t)
  const legacy = {
    tasks: {
      abc: {
        title: 'Prior work', source: 'TODO.md', line: 1, repo: f.repo, status: 'review',
        updated: '2026-01-01', provider: 'fake', tree: join(f.home, 'trees/abc')
      }
    }, limits: { fake: Date.now() / 1000 + 60 }
  }
  fs.writeFileSync(join(f.home, 'state.json'), JSON.stringify(legacy))
  assert.match(f.call('status'), /fake cooldown/)
  f.call('done', 'abc')
  assert.match(f.call('status'), /abc +done/)
})
test('timeout stops worker and keeps reviewable changes', t => {
  const f = fixture(t)
  f.configure(['slow'], { timeout_minutes: 0.02 })
  f.call('run', '--now')
  assert.match(f.call('review'), /Timeout/)
})
test('macOS schedule targets this checkout and removes cleanly', { skip: process.platform !== 'darwin' }, t => {
  const f = fixture(t)
  const fake = join(f.home, 'launchctl')
  fs.writeFileSync(fake, '#!/bin/sh\necho "$@" >> "$HOME/launches"\n', { mode: 0o700 })
  const env = { ...f.env, HOME: f.home, PATH: f.home + ':' + process.env.PATH }
  const path = join(f.home, 'Library/LaunchAgents/local.quotamaxxer.runner.plist')
  const result = spawnSync(cli, ['install'], { env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const xml = fs.readFileSync(path, 'utf8')
  assert.match(xml, /src\/main.ts/)
  assert.match(xml, /<integer>300<\/integer>/)
  assert.match(xml, /<string>run<\/string>/)
  assert.equal(spawnSync(cli, ['uninstall'], { env }).status, 0)
  assert(!fs.existsSync(path))
  assert.match(fs.readFileSync(join(f.home, 'launches'), 'utf8'), /bootstrap.*\nbootout/)
})
test('concurrent agents work in separate branches and individual cancellation leaves the other running', async t => {
  const f = fixture(t)
  f.configure(['slow', 'second'])
  f.response([first, { ...first, title: 'Validate sorting' }])
  f.call('scan')
  const proc = spawn(cli, ['run', '--now'], { env: f.env })
  const finished = once(proc, 'exit')
  try {
    let status = ''
    for (let i = 0; i < 40; i++) {
      status = f.call('status')
      if (status.includes('running') && status.includes('review')) break
      await delay(50)
    }
    const match = status.match(/([a-f0-9]{12}) +running/)
    assert(match)
    f.call('cancel', match[1])
    await finished
    assert.match(f.call('status'), /cancelled/)
    assert.match(f.call('review'), /Tests passed/)
    assert.equal(fs.readdirSync(join(f.home, 'trees')).length, 2)
  } finally { if (proc.exitCode === null) proc.kill() }
})
test('doctor distinguishes login states without disclosing account information', t => {
  const f = fixture(t)
  const providers: Record<string, string[]> = {}
  for (const [name, script] of Object.entries({
    codex: 'echo "Logged in using ChatGPT" >&2',
    claude: 'echo \'{"loggedIn":false,"email":"private@example.com"}\'; exit 1',
    antigravity: 'echo "unsupported option" >&2; exit 1'
  })) {
    const path = join(f.home, name)
    fs.writeFileSync(path, '#!/bin/sh\n' + script, { mode: 0o700 })
    providers[name] = [path]
  }
  f.configure([], { providers })
  const r = spawnSync(cli, ['doctor'], { env: f.env, encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /SIGNED IN +ChatGPT/)
  assert.match(r.stdout, /SIGNED OUT +Claude.*claude auth login/)
  assert.match(r.stdout, /UNKNOWN +Antigravity/)
  assert.doesNotMatch(r.stdout + r.stderr, /private@example/)
  assert.match(f.call('doctor', '--paths-only'), /FOUND +Claude/)
})
test('confirmed signed-out provider never receives discovery or implementation prompts', t => {
  const f = fixture(t)
  const path = join(f.home, 'agy')
  fs.writeFileSync(path, `#!/bin/sh
if [ "$*" = "login --status" ]; then echo "not signed in" >&2; exit 1; fi
touch "$QM_HOME/unexpected"
exit 2
`, { mode: 0o700 })
  f.configure([], { providers: { antigravity: [path], fake: [process.execPath, join(f.home, '..', 'fake.cjs'), 'fake'] } })
  f.call('run', '--now')
  assert.match(f.call('review'), /Tests passed/)
  assert(!fs.existsSync(join(f.home, 'unexpected')))
})

test('deep scan isolates the project and holds inferred improvements', t => {
  const f = fixture(t)
  const fake = join(f.home, '..', 'fake.cjs')
  fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace("if(!p.includes('changes')", `if(!fs.existsSync('sort.ts')||fs.existsSync('.git'))process.exit(4)
    fs.writeFileSync('sort.ts','changed copy')
    if(!p.includes('changes')`))
  f.response([{ ...first, source: 'sort.ts', suggested: true }])
  assert.match(f.call('scan', '--deep'), /held/)
  assert.match(fs.readFileSync(join(f.repo, 'sort.ts'), 'utf8'), /FIXME/)
  assert(!fs.readdirSync(f.home).some(p => p.startsWith('inspect-')))
  assert.match(f.call('usage', '--cached'), /deep → fake/)
})
test('routing honors role preferences, model flags and an independent reviewer', t => {
  const f = fixture(t)
  f.configure(['one', 'two'], { routing: { strategy: 'preferred', preferences: { discovery: 'one', implementation: 'one', review: 'one' }, models: { one: { implementation: 'builder' }, two: { review: 'critic' } } } })
  const fake = join(f.home, '..', 'fake.cjs')
  fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace("if(p.startsWith('Review this'))", `fs.appendFileSync(home+'/args',JSON.stringify(process.argv.slice(2,-1))+'\\n')
  if(p.startsWith('Review this'))`))
  f.call('run', '--now')
  const review = f.call('review')
  assert.match(review, /Independent assessment by two/)
  assert.match(review, /two \/ critic/)
  assert.match(f.call('usage', '--cached'), /implementation → one\/builder/)
  const args = fs.readFileSync(join(f.home, 'args'), 'utf8')
  assert.match(args, /"--model","builder"/)
  assert.match(args, /"--model","critic"/)
})
test('strict quota policy prevents execution with unknown usage', t => {
  const f = fixture(t)
  f.call('scan')
  f.configure(['fake'], { routing: { requireKnownQuota: true } })
  f.call('run', '--now')
  assert(!fs.existsSync(join(f.home, 'trees')))
})
test('Codex usage RPC, Antigravity buckets and Claude status-line samples', t => {
  const f = fixture(t)
  const providers: Record<string, string[]> = {}
  for (const name of ['codex', 'antigravity', 'claude']) {
    const exe = join(f.home, name)
    fs.writeFileSync(exe, `#!/usr/bin/env node
const [command]=process.argv.slice(2)
if(command==='login')console.log('Logged in')
else if(command==='auth')console.log('{"loggedIn":true}')
else if(command==='usage')console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:'flash',remaining_fraction:0.72}]}]}}}))
else if(command==='app-server')require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line)
  if(m.method==='initialize')console.log(JSON.stringify({id:m.id,result:{}}))
  if(m.method==='account/rateLimits/read')console.log(JSON.stringify({id:m.id,result:{rateLimits:{primary:{usedPercent:42,windowDurationMins:300}}}}))
})
else process.exit(5)
`, { mode: 0o700 })
    providers[name] = [exe]
  }
  f.configure([], { providers })
  const data = { rate_limits: { five_hour: { used_percentage: 31 } }, other: 'private-test-data' }
  const importResult = spawnSync(cli, ['usage', '--claude-stdin'], { env: f.env, input: JSON.stringify(data) })
  assert.equal(importResult.status, 0)
  const output = f.call('usage')
  assert.match(output, /5h  58.0% left/)
  assert.match(output, /flash  72.0% left/)
  assert.match(output, /five_hour  69.0% left/)
  assert(!fs.readFileSync(join(f.home, 'state.sqlite')).includes('private-test-data'))
})

test('path exclusion skips queued work and deep scans but allows same-named repositories', t => {
  const f = fixture(t)
  f.call('scan')
  f.configure(['fake'], { exclude: [f.repo] })
  f.call('run', '--now', '--backlog-only')
  assert.match(f.call('backlog'), /queued/)
  f.call('scan', '--deep')
  assert.equal(fs.readFileSync(join(f.home, 'calls'), 'utf8'), 's')
  project(join(f.repo, '..', 'group', 'demo'))
  f.call('scan')
  assert.equal(fs.readFileSync(join(f.home, 'calls'), 'utf8'), 'ss')
  f.configure(['fake'])
  f.call('run', '--now', '--backlog-only')
  assert.doesNotMatch(f.call('backlog'), /queued/)
})

test('unanswered approval requests preserve partial changes without marking work ready', t => {
  const f = fixture(t)
  f.configure(['ask'])
  f.call('run', '--now')
  assert.match(f.call('backlog'), /failed.*interactive approval/)
  assert.match(f.call('review'), /partial/)
})

test('old worker defaults upgrade without changing custom commands or discovery', t => {
  const f = fixture(t)
  const providers = { codex: ['codex', 'exec', '--sandbox', 'workspace-write'],
    claude: ['claude', '-p', '--permission-mode', 'acceptEdits'], antigravity: ['agy', '-p'], custom: ['my-cli'] }
  f.configure([], { providers })
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { config, Store } from './src/core.ts'
    import { Pool } from './src/agents.ts'
    const pool = new Pool(new Store(), config())
    console.log(JSON.stringify([pool.cfg.providers, pool.command('claude', true)]))
  `], { env: f.env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const [commands, discovery] = JSON.parse(result.stdout)
  assert.deepEqual(commands, { ...defaults.providers, custom: ['my-cli'] })
  assert.deepEqual(discovery, ['claude', '-p', '--tools', '', '--'])
})

test('skip survives reconciliation and unskip restores eligibility', t => {
  const f = fixture(t)
  f.call('scan')
  const id = f.call('backlog').split(' ')[0]
  f.call('skip', id)
  f.call('scan', '--refresh')
  f.call('run', '--now', '--backlog-only')
  assert.match(f.call('backlog'), /skipped\/queued/)
  assert(!fs.existsSync(join(f.home, 'trees', id)))
  f.call('unskip', id)
  f.call('run', '--now', '--backlog-only')
  assert.match(f.call('backlog'), /review/)
})

test('tree removal protects edits, preserves the branch and allows retry', t => {
  const f = fixture(t)
  f.call('run', '--now')
  const id = f.call('backlog').split(' ')[0], tree = join(f.home, 'trees', id)
  for (const action of ['delete-tree', 'discard-tree']) {
    assert.equal(spawnSync(cli, [action, id], { env: f.env }).status, 1)
    assert(fs.existsSync(join(tree, 'result')))
  }
  f.call('discard-tree', id, '--yes')
  assert(!fs.existsSync(tree))
  assert(!f.call('review').includes(tree))
  assert.equal(git(f.repo, 'rev-parse', 'qm/' + id), git(f.repo, 'rev-parse', 'HEAD'))
  f.call('retry', id)
  f.call('run', '--now', '--backlog-only')
  assert(fs.existsSync(join(tree, 'result')))
  git(tree, 'add', '.')
  git(tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'save')
  f.call('done', id)
  f.call('delete-tree', id)
  assert(!fs.existsSync(tree))
  assert.match(f.call('backlog'), /done/)
  assert.equal(git(f.repo, 'show', 'qm/' + id + ':result'), 'done')
})
