import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('dashboard keeps Review selection across reordering and tab changes', t => {
  const home = fs.mkdtempSync(join(tmpdir(), 'qm-ui-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.writeFileSync(join(home, 'config.json'), JSON.stringify({ providers: { demo: ['echo'] } }))
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', String.raw`
    import { tui } from './src/ui.ts'
    import { Store, config } from './src/core.ts'
    import assert from 'node:assert/strict'
    import { stripVTControlCharacters as strip } from 'node:util'
    const db = new Store()
    const tasks = ['First','Second'].map(id => ({
      id, title:id, repo:'/code/project', status:'review', tree:'/very/long/worktree/path/'+id,
      deps:[], risk:'low', updated:'today'
    }))
    db.tasks = () => tasks
    db.busy = () => true
    db.set('worker:demo', {pid:1})
    let frame = ''
    Object.assign(process.stdin,{isTTY:true,setRawMode(){}})
    Object.assign(process.stdout,{isTTY:true,columns:65,rows:24,write(s){frame=strip(s);return true}})
    const key = name => process.stdin.emit('keypress',name,{name})
    tui(db,config())
    assert.match(frame,/Scanning projects/)
    key('6')
    key('down')
    key('return')
    assert.match(frame,/\[Esc\] back to Review/)
    tasks.reverse()
    key('escape')
    assert.match(frame,/› Second/)
    key('5')
    assert.match(frame,/PROJECT +STATUS +WORKTREE +TASK/)
    assert.match(frame,/› project +review +Second/)
    assert.match(frame,/\[d\] merged/)
    key('X')
    assert.match(frame,/discard-tree Second LOSE edits/)
    key('escape')
    key('w')
    assert.match(frame,/delete-tree Second/)
    key('escape')
    key('3')
    key('k')
    assert.match(frame,/Confirm skip Second/)
    key('escape')
    key('6')
    assert.match(frame,/› Second/)
    process.exit(0)
  `], { env: { ...process.env, QM_HOME: home }, encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, 0, result.stderr)
})
