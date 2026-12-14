import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { current, rank, record, type Event, refreshUsage } from './quota.ts'
import { type Role, type Config, doctor, Store, which, file, now } from './core.ts'

export const limited = /usage limit|rate.limit(?:ed| exceeded| reached)|quota (?:has been )?(?:exceeded|exhausted)|out of credits|resource_exhausted|hit your limit|insufficient_quota|limit reached/i
export class Pool {
  store: Store
  cfg: Config
  busy = new Set<string>()
  signedOut = new Set<string>()
  interrupted = false
  constructor(store: Store, cfg: Config) {
    this.store = store
    this.cfg = cfg
  }
  choices = new Map<string, { role: Role; model: string; why: string; at: number }>()
  providers: Awaited<ReturnType<typeof doctor>> = []
  async refresh() {
    await refreshUsage(this.store, this.cfg, this.providers)
  }
  take(skip = new Set<string>(), role: Role = 'implementation') {
    const names = Object.keys(this.cfg.providers)
    const start = this.store.get('cursor', 0)
    const events = this.store.get<Event[]>('events', [])
    const choices = []
    for (let i = 0; i < names.length; i++) {
      const index = (start + i) % names.length, p = names[index]
      if (this.signedOut.has(p) || this.busy.has(p) || skip.has(p) || this.store.get('limit:' + p, 0) > Date.now() || !which(this.cfg.providers[p][0])) continue
      const model = this.cfg.routing.models[p]?.[role] || ''
      const score = rank(this.cfg, p, role, current(this.store, p, this.cfg, model), events)
      if (score) choices.push({ p, index, model, ...score })
    }
    const best = choices.sort((a, b) => b.score - a.score)[0]
    if (!best) return
    const { p, index, model, why } = best
    this.busy.add(p)
    this.choices.set(p, { role, model: model || 'default', why, at: Date.now() })
    this.store.set('cursor', index + 1)
    return p
  }
  finish(p: string, outcome: string) {
    this.busy.delete(p)
    const choice = this.choices.get(p)
    if (!choice) return
    this.choices.delete(p)
    record(this.store, { ...choice, provider: p, ms: Date.now() - choice.at, outcome })
  }
  cooldown(p: string) { this.store.set('limit:' + p, Date.now() + this.cfg.cooldown_minutes * 60000) }
  command(p: string, scan: boolean) {
    const args = this.cfg.providers[p]
    if (!scan) return args
    if (this.cfg.discovery?.[p]) return this.cfg.discovery[p]
    if (p === 'codex') return [args[0], 'exec', '--skip-git-repo-check', '--sandbox', 'read-only']
    if (p === 'claude' && this.choices.get(p)?.role === 'deep') return [args[0], '-p', '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep', '--']
    if (p === 'claude') return [args[0], '-p', '--tools', '', '--']
    if (p === 'antigravity') return [args[0], '--sandbox', '--disable-slash-commands', '-p']
    return args
  }
  async invoke(p: string, cwd: string, prompt: string, log: string, stop: () => string, scan = false) {
    const [bin, ...args] = this.command(p, scan)
    const choice = this.choices.get(p)
    if (choice && choice.model !== 'default') {
      const at = args.findIndex(a => a === '--model' || a === '-m')
      if (at >= 0) args[at + 1] = choice.model
      else args.splice(args.indexOf('-p') >= 0 ? args.indexOf('-p') : args.length, 0, '--model', choice.model)
    }
    const exe = which(bin)
    if (!exe) throw Error('Missing ' + bin)
    fs.appendFileSync(log, '\n--- ' + now() + ' ' + p + ' ---\n')
    const child = spawn(exe, [...args, prompt], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.store.set('worker:' + p, { pid: child.pid, log })
    let stdout = '', stderr = '', reason = '', timer: NodeJS.Timeout | undefined
    const start = Date.now()
    const kill = (signal: NodeJS.Signals) => {
      if (child.pid) try { process.kill(-child.pid, signal) } catch { }
    }
    child.stdout.setEncoding('utf8').on('data', (s: string) => { stdout = (stdout + s).slice(-200000); fs.appendFileSync(log, s) })
    child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr = (stderr + s).slice(-8000); fs.appendFileSync(log, s) })
    const check = setInterval(() => {
      if (reason) return
      reason = stop() || (Date.now() - start >= this.cfg.timeout_minutes * 60000 ? 'Timeout' : '')
      if (reason) {
        kill('SIGTERM')
        timer = setTimeout(() => kill('SIGKILL'), 3000)
      }
    }, 250)
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject); child.once('close', resolve)
      })
      return { code, stdout, stderr, reason }
    } finally {
      clearInterval(check); clearTimeout(timer)
      if (reason) kill('SIGKILL')
      this.store.set('worker:' + p, null)
    }
  }
}
export const scanLog = file('discovery.log')
