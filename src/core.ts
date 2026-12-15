import fs from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

process.umask(0o077)
process.env.PATH += ':' + [join(homedir(), '.local/bin'), '/opt/homebrew/bin',
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin'].join(':')
export const home = resolve(process.env.QM_HOME || join(homedir(), '.quotamaxxer'))
export const file = (name: string) => join(home, name)
export const read = (path: string) => fs.readFileSync(path, 'utf8')
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const clean = (s: string) => s.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
export const git = (repo: string, ...args: string[]) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', repo, ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trimEnd()
export const roles = ['discovery', 'deep', 'implementation', 'complex', 'review'] as const
export type Role = typeof roles[number]
const routing = z.object({
  strategy: z.enum(['adaptive', 'preferred', 'round-robin']).default('adaptive'),
  preferredProvider: z.string().default('auto'),
  preferences: z.partialRecord(z.enum(roles), z.string()).default({}),
  models: z.record(z.string(), z.partialRecord(z.enum(roles), z.string().min(1))).default({}),
  quotaGroups: z.record(z.string(), z.string()).default({}),
  preferExpiringQuota: z.boolean().default(true),
  daytimeReservePercent: z.number().min(0).max(100).default(20),
  requireKnownQuota: z.boolean().default(false),
  crossProviderReview: z.boolean().default(true)
})
export const defaults = {
  routing: routing.parse({}), deepScanIntervalDays: 0,
  roots: ['~/code'], exclude: [] as string[], start: '23:00', end: '07:00', parallel: 2,
  notify: true, timeout_minutes: 60, cooldown_minutes: 60,
  providers: {
    codex: ['codex', '--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write'],
    claude: ['claude', '-p', '--permission-mode', 'auto'],
    antigravity: ['agy', '--mode', 'auto', '--sandbox', '--disable-slash-commands', '-p']
  }
}
const hour = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const commands = z.record(z.string().regex(/^[\w-]+$/), z.array(z.string().min(1)).min(1))
const schema = z.object({
  routing, deepScanIntervalDays: z.number().nonnegative(),
  roots: z.array(z.string().min(1)), exclude: z.array(z.string()), start: hour, end: hour,
  parallel: z.number().int().positive(), notify: z.boolean(), timeout_minutes: z.number().positive(),
  cooldown_minutes: z.number().positive(), providers: commands, discovery: z.record(z.string(), z.array(z.string()).min(1)).optional()
})
export type Config = z.infer<typeof schema>
const legacyProviders: Record<string, string[]> = {
  codex: ['codex', 'exec', '--sandbox', 'workspace-write'],
  claude: ['claude', '-p', '--permission-mode', 'acceptEdits'],
  antigravity: ['agy', '-p']
}
export function config(): Config {
  const path = file('config.json')
  const cfg = schema.parse({ ...defaults, ...(fs.existsSync(path) ? JSON.parse(read(path)) : {}) })
  // Upgrade only exact old defaults in memory. Keep custom commands and disabled providers intact.
  for (const name of Object.keys(defaults.providers) as (keyof typeof defaults.providers)[]) {
    if (JSON.stringify(cfg.providers[name]) === JSON.stringify(legacyProviders[name]))
      cfg.providers[name] = [...defaults.providers[name]]
  }
  return cfg
}
export function setProjects(paths: string[], enabled: boolean) {
  const path = file('config.json')
  const raw = fs.existsSync(path) ? JSON.parse(read(path)) : defaults
  const cfg = schema.parse({ ...defaults, ...raw })
  const excluded = new Set(cfg.exclude)
  for (const repo of paths) {
    if (enabled) excluded.delete(repo)
    else excluded.add(repo)
  }
  cfg.exclude = [...excluded]
  const tmp = path + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ ...raw, exclude: cfg.exclude }, null, 2) + '\n', { flag: 'wx' })
  try { fs.renameSync(tmp, path) } finally { fs.rmSync(tmp, { force: true }) }
  return cfg
}
export function within(c: Config, now = new Date().toTimeString().slice(0, 5)) {
  return c.start < c.end ? c.start <= now && now < c.end : c.start <= now || now < c.end
}
export function which(name: string) {
  const paths = name.includes('/') ? [resolve(name)] : process.env.PATH!.split(':').filter(Boolean).map(d => resolve(d, name))
  return paths.find(p => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false } })
}
const probes = new Map([
  ['codex', { args: ['login', 'status'], login: 'codex login' }],
  ['claude', { args: ['auth', 'status', '--json'], login: 'claude auth login' }],
  ['antigravity', { args: ['login', '--status'], login: 'agy login' }]
])
type Auth = 'Signed in' | 'Signed out' | 'Unknown' | 'Unchecked' | 'Checking'
function checkLogin(name: string, path: string, args: string[]): Promise<Auth> {
  return new Promise(resolve => {
    execFile(path, args, { timeout: 6000, killSignal: 'SIGKILL', maxBuffer: 65536 }, (error, stdout, stderr) => {
      // Status output can contain account identifiers. Never print or persist it.
      if (error && error.code !== 1) return resolve('Unknown')
      if (name === 'claude') {
        try {
          const value = JSON.parse(stdout).loggedIn
          if (value === false) return resolve('Signed out')
          if (value === true && !error) return resolve('Signed in')
        } catch { /* Older clients may return plain text. */ }
      }
      const text = stdout + '\n' + stderr
      if (/not (logged|signed) in|not authenticated|signed out/i.test(text)) return resolve('Signed out')
      if (!error && (name === 'antigravity' || /(?:logged|signed) in/i.test(text))) return resolve('Signed in')
      resolve('Unknown')
    }).stdin?.end()
  })
}
export function installations(c: Config, check = true) {
  const labels: Record<string, string> = { codex: 'ChatGPT / Codex', claude: 'Claude Code', antigravity: 'Antigravity' }
  return Object.entries({ ...defaults.providers, ...c.providers }).map(([name, [bin]]) => {
    const path = which(bin), enabled = Object.hasOwn(c.providers, name)
    const hint = name === 'antigravity' && !path && which('agy-ide') ? ' (IDE only, install agy)' : ''
    const auth: Auth = check && enabled && path && probes.has(name) ? 'Checking' : 'Unchecked'
    const text = [path ? 'FOUND  ' : 'MISSING', (labels[name] || name).padEnd(16), bin, path || 'unavailable', hint, enabled ? '' : '[disabled]'].join(' ').trimEnd()
    return { name, path, enabled, text, auth: auth as Auth }
  })
}
export async function doctor(c: Config, check = true) {
  return Promise.all(installations(c, check).map(async item => {
    const probe = probes.get(item.name)
    if (item.auth === 'Checking' && item.path && probe) {
      item.auth = await checkLogin(item.name, item.path, probe.args)
      item.text = item.auth.toUpperCase().padEnd(12) + item.text.slice(7)
      if (item.auth === 'Signed out') item.text += '  →  ' + probe.login
    } else if (check && item.enabled && item.path) item.text += '  [auth unchecked]'
    return item
  }))
}
export type Task = {
  id: string; repo: string; source: string; line: number; title: string; detail: string; priority: number
  risk: string; effort: string; deps: string[]; local: boolean; status: string; updated: string
  firstSeen?: string; lastSeen?: string; sources?: string[]; aliases?: string[]; related?: string[]
  parent?: string; confidence?: string; observedHead?: string; assessment?: string
  skipped?: boolean; pendingReview?: boolean; suggested?: boolean; model?: string; reviewer?: string; feedback?: string; reviewModel?: string
  provider?: string; tree?: string; log?: string; changes?: string; output?: string; base?: string; reason?: string
}
export type Project = { repo: string; fingerprint: string; status: string; count: number; updated: string }
export const now = () => new Date().toISOString()
export function alive(pid: number) {
  try { process.kill(pid, 0); return true } catch { return false }
}
export class Store {
  db: DatabaseSync
  constructor(preview = false) {
    if (preview && fs.existsSync(file('state.sqlite'))) {
      this.db = new DatabaseSync(file('state.sqlite'), { readOnly: true })
      return
    }
    if (!preview) fs.mkdirSync(home, { recursive: true })
    this.db = new DatabaseSync(preview ? ':memory:' : file('state.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY, at TEXT, id TEXT, repo TEXT, event TEXT, data TEXT);
      CREATE INDEX IF NOT EXISTS history_id ON history(id,seq);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);`)
    if (preview) return
    if (!this.get('imported', false)) this.transaction(() => {
      if (this.get('imported', false)) return
      if (fs.existsSync(file('state.json'))) {
        const legacy = JSON.parse(read(file('state.json')))
        for (const [id, t] of Object.entries<Task>(legacy.tasks || {})) {
          this.save(Object.assign({ priority: 2, deps: [], risk: 'unknown', effort: '?', detail: '', local: false }, t, { id }))
        }
        for (const [p, until] of Object.entries<number>(legacy.limits || {})) this.set('limit:' + p, until * 1000)
      }
      this.set('imported', true)
    })
    if (!this.get('historyStarted', false)) this.transaction(() => {
      for (const task of this.tasks()) {
        if (!this.db.prepare('SELECT 1 FROM history WHERE id=? LIMIT 1').get(task.id))
          this.event(task.id, task.repo, 'existing task', task)
      }
      this.set('historyStarted', true)
    })
  }
  transaction(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try { fn(); this.db.exec('COMMIT') } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT v FROM kv WHERE k=?').get(key)
    return row ? JSON.parse(String(row.v)) : fallback
  }
  set(key: string, value: unknown) { this.db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(key, JSON.stringify(value)) }
  tasks(): Task[] {
    return this.db.prepare('SELECT data FROM jobs').all().map(row => JSON.parse(String(row.data)))
      .sort((a: Task, b: Task) => a.priority - b.priority || a.title.localeCompare(b.title))
  }
  event(id: string, repo: string, event: string, data: unknown) {
    this.db.prepare('INSERT INTO history(at,id,repo,event,data) VALUES(?,?,?,?,?)').run(now(), id, repo, event, JSON.stringify(data))
  }
  history(id?: string) {
    const rows = id ? this.db.prepare('SELECT * FROM history WHERE id=? ORDER BY seq').all(id) :
      this.db.prepare('SELECT * FROM history ORDER BY seq DESC').all()
    return clean(rows.map(row => {
      const data = JSON.parse(String(row.data))
      const label = [row.at, row.id || 'scan', row.repo, row.event].join('  ')
      if (!row.id) return label + ' · ' + data.added + ' new, ' + data.matched + ' matched, ' + data.held + ' held, ' + data.moved + ' moved'
      const summary = label + ' · ' + data.title + ' [' + data.status + ']'
      if (!id) return summary
      return [summary, [data.source + ':' + data.line, data.provider, data.model, data.head?.slice(0, 10), data.parent && 'follow-up to ' + data.parent].filter(Boolean).join(' · '),
        data.detail, data.reason, data.tree, data.summary, data.review].filter(Boolean).join('\n  ')
    }).join('\n') || 'No recorded history')
  }
  save(t: Task, event?: string) {
    const row = this.db.prepare('SELECT data FROM jobs WHERE id=?').get(t.id)
    const previous: Task | undefined = row ? JSON.parse(String(row.data)) : undefined
    t.firstSeen ??= previous?.firstSeen ?? t.updated ?? now()
    t.updated = now()
    this.event(t.id, t.repo, event ?? (previous?.status === t.status ? 'updated' : t.status), {
      status: t.status, title: t.title, source: t.source, line: t.line, detail: t.detail, reason: t.reason, provider: t.provider,
      model: t.model, base: t.base, head: t.observedHead, parent: t.parent, related: t.related, sources: t.sources, tree: t.tree,
      summary: t.output?.slice(-1200), review: t.feedback?.slice(-1200), changes: t.changes?.slice(0, 1200)
    })
    this.db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?)').run(t.id, JSON.stringify(t))
  }
  projects() { return this.get<Project[]>('projects', []) }
  paused() { return fs.existsSync(file('paused')) }
  pause(flag: boolean) { if (flag) fs.writeFileSync(file('paused'), ''); else fs.rmSync(file('paused'), { force: true }) }
  busy() { const pid = this.get('pid', 0); return pid > 0 && alive(pid) }
  async exclusive(fn: () => Promise<void>) {
    this.transaction(() => {
      if (this.busy()) throw Error('Already running')
      this.set('pid', process.pid)
      for (const t of this.tasks()) if (t.status === 'running') this.save({ ...t, status: 'paused', reason: 'Interrupted' })
    })
    try { await fn() } finally { this.set('activity', ''); this.set('pid', 0) }
  }
}
