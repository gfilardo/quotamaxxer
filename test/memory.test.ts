import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { git } from '../src/core.ts'
const proposal = { title: 'Export reports as PDF', detail: 'Include a download action', source: 'ROADMAP.md', line: 1, risk: 'low', priority: 1, effort: 'M', related: ['report.ts'] }
function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'qm-memory-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'demo'), home = join(root, 'state')
  fs.mkdirSync(repo); fs.mkdirSync(home); git(repo, 'init', '-q')
  function write(path: string, text: string) { fs.writeFileSync(join(repo, path), text) }
  function commit() {
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'update')
  }
  write('ROADMAP.md', '- [ ] Export reports as PDF\n' + 'old detail\n'.repeat(20) + 'unrelated old section')
  write('report.ts', 'export const format = "csv"')
  commit()
  const fake = join(root, 'agent.cjs')
  fs.writeFileSync(fake, `const fs=require('fs'),p=process.argv.at(-1),d=process.env.QM_HOME
  fs.appendFileSync(d+'/calls',JSON.stringify(p)+'\\n')
  if(p.includes('FAIL_HERE')&&fs.existsSync(d+'/fail'))process.exit(1)
  console.log(fs.readFileSync(d+'/response','utf8'))`)
  fs.writeFileSync(join(home, 'config.json'), JSON.stringify({ roots: [repo], providers: { agent: [process.execPath, fake] } }))
  const response = (tasks: object[], data = {}) => fs.writeFileSync(join(home, 'response'), JSON.stringify({ tasks, ...data }))
  response([proposal], { notes: ['Reports use a shared renderer'] })
  function invoke(...args: string[]) {
    return spawnSync(resolve('quotamaxxer'), args, { env: { ...process.env, QM_HOME: home }, encoding: 'utf8', timeout: 20000 })
  }
  function call(...args: string[]) {
    const r = invoke(...args)
    assert.equal(r.status, 0, r.stderr + ' ' + r.stdout)
    return r.stdout
  }
  function calls(): string[] { return fs.existsSync(join(home, 'calls')) ? fs.readFileSync(join(home, 'calls'), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l)) : [] }
  const scan = () => call('scan')
  const id = () => call('backlog').split(' ')[0]
  return { repo, home, call, invoke, scan, response, write, commit, calls, id }
}
test('dry run is read-only, empty commits and file moves cost zero requests', t => {
  const f = fixture(t)
  assert.match(f.call('scan', '--dry-run'), /added ROADMAP/)
  assert(!fs.existsSync(join(f.home, 'state.sqlite')))
  f.scan()
  const id = f.id()
  f.commit()
  f.write('unrelated.ts', 'export const x = 1')
  f.commit()
  f.scan()
  git(f.repo, 'mv', 'ROADMAP.md', 'plan.md')
  f.commit()
  f.scan()
  assert.equal(f.calls().length, 1)
  assert.equal(f.id(), id)
  assert.match(f.call('memory', 'demo'), /Reports use a shared renderer[\s\S]*plan.md/)
  assert.match(f.call('history', id), /source moved/)
  fs.unlinkSync(join(f.repo, 'plan.md'))
  f.scan()
  assert.match(f.call('status'), /held.*Reassess/)
})
test('only changed sections are sent, rewording preserves identity and cancellation', t => {
  const f = fixture(t)
  f.scan()
  const id = f.id()
  const change = '- [ ] Download PDF documents from reports'
  f.write('ROADMAP.md', change + '\n' + 'old detail\n'.repeat(20) + 'unrelated old section')
  f.response([{ ...proposal, title: 'Download a PDF report', sameAs: id, confidence: 'high' }])
  f.scan()
  assert.equal(f.id(), id)
  assert.match(f.calls()[1], /Download PDF documents/)
  assert(!f.calls()[1].includes('unrelated old section'))
  assert.match(f.calls()[1], /shared renderer/)
  f.call('cancel', id)
  f.response([proposal])
  f.call('scan', '--full')
  assert.match(f.call('backlog'), /cancelled/)
  assert.match(f.call('history', id), /Export reports as PDF[\s\S]+Download a PDF report[\s\S]+cancelled/)
})
test('new unrelated tasks leave prior work intact, linked changes can suggest completion', t => {
  const f = fixture(t)
  f.scan()
  const id = f.id()
  f.write('ideas.md', '- [ ] Add filters')
  f.response([{ ...proposal, title: 'Add filters', source: 'ideas.md', related: [] }])
  f.scan()
  assert.match(f.call('backlog'), /queued.*Export/)
  f.write('report.ts', 'export const format = "pdf"')
  f.commit()
  f.response([], { possiblyDone: [id] })
  f.scan()
  assert.match(f.calls().at(-1)!, /report.ts/)
  assert.match(f.call('status'), /held.*Possibly implemented/)
  f.call('done', id)
  f.write('ideas.md', '- [ ] Also export in bulk')
  f.response([{ ...proposal, source: 'ideas.md', sameAs: id, title: 'Download PDF reports' },
  { ...proposal, source: 'ideas.md', followUpTo: id, title: 'Bulk export' }])
  f.scan()
  assert.match(f.call('status'), /done.*Export/)
  assert.match(f.call('status'), /held.*Bulk export.*Follow-up/)
})
test('failed batch never advances the project baseline, successful parts are reused', t => {
  const f = fixture(t)
  f.write('ROADMAP.md', 'new content\n'.repeat(5000) + 'FAIL_HERE')
  fs.writeFileSync(join(f.home, 'fail'), '')
  assert.equal(f.invoke('scan').status, 1)
  assert.equal(f.call('backlog'), '')
  assert.equal(f.calls().length, 2)
  fs.unlinkSync(join(f.home, 'fail'))
  f.scan()
  assert.equal(f.calls().length, 3)
  assert.equal(f.call('backlog').trim().split('\n').length, 1)
  f.scan()
  assert.equal(f.calls().length, 3)
})

test('discovery sends the 35 highest ranked prior tasks in one request', t => {
  const f = fixture(t)
  const others = Array.from({ length: 35 }, (_, i) => ({ ...proposal, title: 'Archive invoices ' + i }))
  f.response([...others, proposal])
  f.scan()
  f.write('ROADMAP.md', '- [ ] Export reports as PDF with bookmarks')
  f.response([])
  f.scan()
  const calls = f.calls()
  assert.equal(calls.length, 2)
  assert.match(calls[1], /"title":\s*"Export reports as PDF"/)
  assert.equal(calls[1].match(/Archive invoices /g)?.length, 34)
})
