import { spawn, execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { z } from 'zod'
import { type Config, type Role, Store, doctor, clean } from './core.ts'

export type Window = { label: string; left: number; reset?: number }
export type Reading = { at: number; source: string; windows: Window[]; blocked?: boolean }
const ttl = 15 * 60000
const percent = z.number().min(0).max(100)
const codexWindow = z.object({ usedPercent: percent, resetsAt: z.number().nullish(), windowDurationMins: z.number().nullish() })
const claudeWindow = z.object({ used_percentage: percent, resets_at: z.number().nullish() })
const bucket = z.object({ id: z.string(), remaining_fraction: z.number().min(0).max(1), reset_time: z.union([z.string(), z.number()]).nullish() })
export function parseQuota(provider: string, raw: unknown): Reading {
  const result: Reading = { source: provider, windows: [], at: Date.now() }
  if (provider === 'codex') {
    const data = z.object({
      ordinaryUsageAllowed: z.boolean().nullish(), rateLimits: z.object({
        primary: codexWindow.nullish(), secondary: codexWindow.nullish(), spendControlReached: z.boolean().nullish()
      })
    }).parse(raw)
    result.blocked = data.ordinaryUsageAllowed === false || data.rateLimits.spendControlReached === true
    for (const k of ['primary', 'secondary'] as const) {
      const w = data.rateLimits[k]
      if (w) result.windows.push({ label: w.windowDurationMins ? w.windowDurationMins / 60 + 'h' : k, left: 100 - w.usedPercent, reset: w.resetsAt ? w.resetsAt * 1000 : undefined })
    }
  } else if (provider === 'claude') {
    const data = z.object({ rate_limits: z.record(z.string(), claudeWindow.nullish()) }).parse(raw)
    for (const [label, w] of Object.entries(data.rate_limits)) if (w)
      result.windows.push({ label, left: 100 - w.used_percentage, reset: w.resets_at ? w.resets_at * 1000 : undefined })
    result.source = 'Claude status line'
  } else if (provider === 'antigravity') {
    const { command } = z.object({ command: z.object({ data: z.object({ groups: z.union([z.array(z.object({ buckets: z.array(bucket) })), z.object({ buckets: z.array(bucket) })]) }) }) }).parse(raw)
    for (const group of [command.data.groups].flat()) for (const w of group.buckets) {
      const reset = typeof w.reset_time === 'number' ? w.reset_time * 1000 : Date.parse(w.reset_time || '')
      result.windows.push({ label: w.id, left: 100 * w.remaining_fraction, reset: reset || undefined })
    }
  }
  if (!result.blocked && !result.windows.length) throw Error('No quota windows')
  return result
}

// The local Codex app server exposes account reads without creating a thread or turn.
function codexUsage(exe: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] })
    const timeout = setTimeout(() => finish(), 7500)
    let ended = false
    function finish(data?: unknown) {
      if (ended) return
      ended = true; clearTimeout(timeout); child.stdin.end(); child.kill()
      if (data) resolve(data); else reject(Error('Usage unavailable'))
    }
    const send = (o: object) => child.stdin.write(JSON.stringify(o) + '\n')
    child.once('error', () => finish()); child.once('exit', () => finish())
    child.stdin.on('error', () => finish())
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const msg = JSON.parse(line)
        if (msg.id === 1 && msg.result) {
          send({ method: 'initialized' })
          send({ method: 'account/rateLimits/read', id: 2 })
        } else if (msg.id === 2 || msg.error) finish(msg.result)
      } catch { /* Ignore non-protocol diagnostics. */ }
    })
    send({ id: 1, method: 'initialize', params: { capabilities: null, clientInfo: { name: 'quotamaxxer', title: null, version: '0.4.0' } } })
  })
}
export function saveReading(db: Store, p: string, r: Reading) {
  db.set('quota:' + p, r)
  const history = db.get<Reading[]>('samples:' + p, [])
  if (!history.length || r.at - history[0].at >= 60000) db.set('samples:' + p, [r, ...history].slice(0, 200))
}
export async function refreshUsage(db: Store, cfg: Config, providers: Awaited<ReturnType<typeof doctor>>, force = false) {
  await Promise.all(providers.filter(p => p.enabled).map(async p => {
    const key = 'probe:' + p.name
    if (!p.path || p.auth === 'Signed out') {
      db.set(key, { at: Date.now(), state: p.path ? 'Signed out' : 'Missing' })
      return
    }
    if (!['codex', 'antigravity'].includes(p.name)) {
      db.set(key, { at: Date.now(), state: p.name === 'claude' ? 'Awaiting status line' : 'No quota probe' })
      return
    }
    const prev = db.get(key, { at: 0, state: '' })
    if (!force && Date.now() - prev.at < 60000 && prev.state !== 'Signed out') return
    try {
      const data = p.name === 'codex' ? await codexUsage(p.path) :
        JSON.parse((await promisify(execFile)(p.path, ['usage', '--json'], { timeout: 8000, killSignal: 'SIGKILL' })).stdout)
      saveReading(db, p.name, parseQuota(p.name, data))
      db.set(key, { at: Date.now(), state: 'Live' })
    } catch { db.set(key, { at: Date.now(), state: 'Probe unavailable' }) }
  }))
}
export function current(db: Store, p: string, cfg: Config, model?: string) {
  const r = db.get<Reading | null>('quota:' + p, null)
  if (!r || (!r.blocked && Date.now() - r.at > ttl)) return
  const group = model && cfg.routing.quotaGroups[model]
  const windows = r.windows.filter(w => !group || p !== 'antigravity' || w.label === group)
  if (r.blocked) return { ...r, windows }
  const fresh = windows.filter(w => !w.reset || w.reset > Date.now())
  if (!fresh.length) return
  return { ...r, windows: fresh }
}
export type Event = { at: number; provider: string; role: Role; model: string; outcome: string; ms: number; why: string }
export function record(db: Store, event: Event) {
  db.set('events', [event, ...db.get<Event[]>('events', [])].slice(0, 500))
}
export function rank(c: Config, p: string, role: Role, r: Reading | undefined, history: Event[]) {
  const policy = c.routing, preferred = policy.preferences[role] || policy.preferredProvider
  const left = r ? Math.min(...r.windows.map(w => w.left)) : undefined
  if (r?.blocked || left !== undefined && left <= policy.daytimeReservePercent || left === undefined && policy.requireKnownQuota) return
  const reset = r?.windows.filter(w => w.reset).sort((a, b) => a.reset! - b.reset!)[0]?.reset
  const hours = reset ? Math.max(0, (reset - Date.now()) / 3600000) : Infinity
  const model = policy.models[p]?.[role] || 'default'
  const past = history.filter(e => e.provider === p && e.model === model && e.role === role && ['ok', 'failed'].includes(e.outcome)).slice(0, 30)
  const quality = (past.filter(e => e.outcome === 'ok').length + 2) / (past.length + 4)
  const urgency = policy.preferExpiringQuota ? 80 / (1 + hours / 3) : 0
  const bonus = p === preferred ? 15 : 0
  const score = policy.strategy === 'adaptive' ? (left ?? 30) * 0.45 + urgency + bonus + quality * (role === 'complex' ? 40 : 15) :
    policy.strategy === 'preferred' ? bonus : 0
  const why = [policy.strategy, left === undefined ? 'quota unknown' : left.toFixed(1) + '% left',
  reset ? 'reset in ' + hours.toFixed(1) + 'h' : '', bonus && policy.strategy !== 'round-robin' ? 'preferred' : '', past.length ? past.length + ' past runs' : ''].filter(Boolean).join(', ')
  return { score, why }
}
export function usageLines(db: Store, cfg: Config, history = false) {
  const rows = [cfg.routing.strategy + ' · reserve ' + cfg.routing.daytimeReservePercent + '% · unknown ' + (cfg.routing.requireKnownQuota ? 'blocked' : 'eligible')]
  const events = db.get<Event[]>('events', [])
  for (const p of Object.keys(cfg.providers)) {
    const state = db.get('probe:' + p, { state: 'Unchecked' }).state
    const r = ['Signed out', 'Missing'].includes(state) ? undefined : current(db, p, cfg)
    const limit = db.get('limit:' + p, 0)
    const recent = events.filter(e => e.provider === p)
    rows.push(p + '  ' + (r?.blocked ? 'Blocked' : !r ? 'Unknown · ' + (state === 'Live' ? 'stale' : state) : r.source + ' · ' + new Date(r.at).toLocaleTimeString() + (state === 'Live' || p === 'claude' ? '' : ' · ' + state)) +
      (limit > Date.now() ? ' · cooldown until ' + new Date(limit).toLocaleTimeString() : ''))
    for (const w of r?.windows || []) rows.push('  ' + clean(w.label) + '  ' + w.left.toFixed(1) + '% left' + (w.reset ? '  resets ' + new Date(w.reset).toLocaleString() : ''))
    if (recent.length) rows.push('  ' + recent.filter(e => e.outcome === 'ok').length + '/' + recent.length + ' successful attempts')
    if (history) for (const sample of db.get<Reading[]>('samples:' + p, []).slice(0, 10))
      rows.push('  ' + new Date(sample.at).toLocaleString() + ' ' + sample.windows.map(w => clean(w.label) + ' ' + w.left.toFixed(1) + '%').join(' '))
  }
  rows.push('RECENT ROUTES')
  for (const e of events.slice(0, history ? 100 : 10)) rows.push(clean(new Date(e.at).toLocaleTimeString() + ' ' + e.role + ' → ' + e.provider + '/' + e.model + ' ' + e.outcome + ' ' + Math.round(e.ms / 1000) + 's · ' + e.why))
  return rows
}
