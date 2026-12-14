import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

test('Claude setup feeds quota from status-line JSON and restores existing settings', t => {
  const root = fs.mkdtempSync(join(tmpdir(), "qm 'user "))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, CLAUDE_CONFIG_DIR: root, QM_HOME: join(root, 'state') }
  const run = (...args: string[]) => execFileSync(resolve('quotamaxxer'), args, { env, encoding: 'utf8' })
  const file = join(root, 'settings.json')
  const settings = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const render = (input: string) => execFileSync('/bin/sh', ['-c', settings().statusLine.command], { input, encoding: 'utf8', env })
  const data = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12 }, seven_day: { used_percentage: 79 } } })
  run('claude-quota', 'install')
  assert.equal(render('{}'), '')
  assert.equal(render(data).trim(), '5h 88% left · 7d 21% left')
  assert.match(run('usage', '--cached'), /seven_day +21.0% left/)
  run('claude-quota', 'uninstall')
  assert.deepEqual(settings(), {})
  const before = { theme: 'dark', statusLine: { type: 'command', command: 'cat; echo done', padding: 2 } }
  fs.writeFileSync(file, JSON.stringify(before))
  run('claude-quota', 'install')
  run('claude-quota', 'install')
  assert.equal(render(data), data + 'done\n')
  run('claude-quota', 'uninstall')
  assert.deepEqual(settings(), before)
})
