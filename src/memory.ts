import fs from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { clean, file, git, hash, now, type Store, type Task } from './core.ts'

export const matchDoc = /(?:todo|to-do|roadmap|improvement|backlog|tasks?|plan|next[-_ ]steps|bugs?|ideas?|milestone|proposal)/i
export const sensitive = /(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/)|(?:secret|credential|private.key|password)/i
export const code = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|swift|java|kt|dart|cs|cpp|c|h|sh|vue|svelte|scala)$/i
export type Doc = { path: string; local: boolean; text: string; start?: number }
type Entry = { path: string; blob: string; local: boolean; analyzed: string; lines?: string[]; relevant: boolean }
export type Memory = { head: string; files: Entry[]; notes: string[]; updated: string }
export const memoryKey = (repo: string) => 'memory:' + repo
export const sources = (t: Task) => t.sources ?? [t.source]
const lineKey = (line: string) => hash(line.trim()).slice(0, 16)

// Keep fingerprints rather than a second full copy of every document.
function sections(text: string, previous: string[] | undefined, source: boolean, linked: boolean) {
  const lines = text.split('\n'), keys = lines.map(lineKey)
  const remaining = new Map<string, number>()
  for (const key of previous || []) remaining.set(key, (remaining.get(key) || 0) + 1)
  const ranges: { start: number; end: number }[] = []
  for (const [i, key] of keys.entries()) {
    if (remaining.get(key)) { remaining.set(key, remaining.get(key)! - 1); continue }
    if (source && !linked && !/\b(TODO|FIXME)\b/i.test(lines[i])) continue
    const radius = source ? 6 : 3
    const start = Math.max(0, i - radius), end = Math.min(lines.length, i + radius + 1)
    const last = ranges.at(-1)
    if (last && start <= last.end) last.end = end
    else ranges.push({ start, end })
  }
  return { keys, parts: ranges.map(({ start, end }) => ({ start: start + 1, text: lines.slice(start, end).join('\n') })) }
}

export function plan(db: Store | undefined, repo: string, full = false) {
  const head = git(repo, 'rev-parse', '--verify', 'HEAD')
  const old = db?.get<Memory | undefined>(memoryKey(repo), undefined)
  const prior = db?.tasks().filter(t => t.repo === repo) || []
  const before = new Map(old?.files.map(e => [e.path, e]))
  const tracked = new Map<string, string>()
  for (const row of git(repo, 'ls-tree', '-rz', head).split('\0')) {
    const match = /^100\d+ blob (\w+)\t([\s\S]+)$/.exec(row)
    if (match) tracked.set(match[2], match[1])
  }
  const dirty = new Set([...git(repo, 'diff', '--name-only', '-z', head).split('\0'),
  ...git(repo, 'ls-files', '-z', '-o', '--exclude-standard').split('\0')].filter(Boolean))
  const files: Entry[] = [], docs: Doc[] = [], changes: string[] = []
  const removed = new Set(before.keys()), moved = new Map<string, string>()
  const changed = new Set<string>()
  const algorithm = head.length === 64 ? 'sha256' : 'sha1'
  const references = new Set(prior.flatMap(t => [...sources(t), ...(t.related || [])]))
  const candidates = [...new Set([...tracked.keys(), ...dirty])].sort()
  const pending: { path: string; blob: string; local: boolean; raw?: Buffer }[] = []
  for (const path of candidates) {
    if (sensitive.test(path) || !(code.test(path) || /\.(md|markdown|txt|org|rst)$/i.test(path) || (!basename(path).includes('.') && matchDoc.test(path)))) continue
    const local = dirty.has(path), abs = join(repo, path)
    const prev = before.get(path)
    if (!full && !local && prev && !prev.local && prev.blob === tracked.get(path)) {
      files.push(prev); removed.delete(path); continue
    }
    if (!fs.existsSync(abs) || fs.realpathSync(abs) !== abs || !fs.statSync(abs).isFile() || fs.statSync(abs).size > 500000) continue
    const raw = local ? fs.readFileSync(abs) : undefined
    const blob = raw ? createHash(algorithm).update('blob ' + raw.length + '\0').update(raw).digest('hex') : tracked.get(path)!
    removed.delete(path)
    if (!full && prev?.blob === blob && prev.local === local) { files.push(prev); continue }
    pending.push({ path, blob, local, raw })
  }
  for (const { path, blob, local, raw } of pending) {
    let prev = before.get(path)
    if (!prev) {
      const from = [...removed].find(name => before.get(name)?.blob === blob)
      if (from) {
        prev = before.get(from)!
        moved.set(from, path); removed.delete(from)
        changes.push('renamed ' + from + ' → ' + path)
        if (!full) { files.push({ ...prev, path, local }); continue }
      }
    }
    if (!full && prev?.blob === blob) {
      files.push({ ...prev, path, local })
      changes.push((local ? 'local ' : 'committed ') + path)
      continue
    }
    const text = (raw ?? fs.readFileSync(join(repo, path))).toString('utf8')
    const source = code.test(path)
    const linked = references.has(path) || references.has(prev?.path || path) ||
      source && prior.some(t => ['queued', 'held', 'paused'].includes(t.status) &&
        basename(path).split('.')[0].split(/[-_]|(?=[A-Z])/).some(word => word.length >= 5 && words(t.title + ' ' + t.detail).has(word.toLowerCase())))
    const relevant = !text.includes('\0') && (linked || (source ? /\b(TODO|FIXME)\b/i.test(text) :
      matchDoc.test(path) || /\[ \]|\b(?:TODO|FIXME|roadmap|backlog|future work|next steps|improvements?)\b/i.test(text)))
    const entry: Entry = { path, blob, local, relevant, analyzed: now() }
    files.push(entry)
    changed.add(path)
    if (!relevant && !prev?.relevant) continue
    changes.push((prev ? 'updated ' : 'added ') + path)
    if (!relevant) continue
    const { keys, parts } = sections(text, !full ? prev?.lines : undefined, source, linked)
    entry.lines = keys
    // Pure deletions have no new lines. Include the surviving neighborhood for reassessment.
    if (!parts.length && prev?.lines && prev.lines.length > keys.length && text.trim()) {
      const at = prev.lines.findIndex((key, i) => key !== keys[i])
      const start = Math.max(0, at - 4)
      parts.push({ start: start + 1, text: text.split('\n').slice(start, at + 5).join('\n') })
    }
    for (const part of parts) {
      let line = part.start
      for (let offset = 0; offset < part.text.length; offset += 7000) {
        const fragment = part.text.slice(offset, offset + 7000)
        docs.push({ path, local, start: line, text: fragment })
        line += fragment.split('\n').length - 1
      }
    }
  }
  for (const name of removed) if (before.get(name)?.relevant || references.has(name)) changes.push('removed ' + name)
  const memory: Memory = { head, files, updated: now(), notes: old?.notes || [] }
  const fingerprint = hash(JSON.stringify(files.map(e => [e.path, e.blob, e.local]).sort()))
  const batches: Doc[][] = []
  let bytes = 0
  for (const doc of docs) {
    const size = Buffer.byteLength(JSON.stringify(doc))
    if (!batches.length || bytes + size > 46000) { batches.push([]); bytes = 0 }
    batches.at(-1)!.push(doc); bytes += size
  }
  return { memory, old, prior, before, changed, moved, removed, docs, batches, changes, fingerprint }
}
export type Plan = ReturnType<typeof plan>

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\d]{3,}/gu) || [])
function lexical(a: Set<string>, b: Set<string>) {
  return [...a].filter(v => b.has(v)).length / Math.sqrt(Math.max(1, a.size * b.size))
}
function embeddings(texts: string[]) {
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/swift')) return [] as number[][]
  const helper = fileURLToPath(new URL('./similarity.swift', import.meta.url))
  const result = spawnSync('/usr/bin/swift', ['-module-cache-path', file('swift-cache'), helper],
    { input: JSON.stringify(texts), encoding: 'utf8', timeout: 12000, maxBuffer: 16000000 })
  if (result.status !== 0) return [] as number[][]
  try { return JSON.parse(result.stdout) as number[][] } catch { return [] as number[][] }
}
// Similarity chooses what to show the model. It never silently merges two jobs.
export function shortlist(prior: Task[], docs: Doc[]) {
  if (prior.length <= 35) return prior
  const paths = new Set(docs.map(d => d.path))
  const text = docs.map(d => d.text).join('\n')
  const query = words(text)
  const ranked = prior.map(t => ({
    t, score: lexical(query, words(t.title + ' ' + t.detail)) +
      (sources(t).some(path => paths.has(path)) ? 0.25 : 0)
  })).sort((a, b) => b.score - a.score)
  const [vector, ...candidates] = embeddings([text.slice(0, 6000), ...ranked.slice(0, 400).map(({ t }) => t.title)])
  if (vector) for (const [i, v] of candidates.entries()) ranked[i].score += v.reduce((sum, n, j) => sum + n * vector[j], 0)
  return ranked.sort((a, b) => b.score - a.score).slice(0, 35).map(v => v.t)
}
export function context(prior: Task[], notes: string[]) {
  return JSON.stringify({
    notes: notes.slice(-8), known: prior.map(t => ({
      id: t.id, title: t.title, status: t.status,
      source: t.source, aliases: t.aliases?.slice(-2), scope: t.detail.slice(0, 150)
    }))
  })
}
export function memoryReport(db: Store, query?: string) {
  const repos = new Set([...db.projects().map(p => p.repo), ...db.tasks().map(t => t.repo)])
  for (const row of db.db.prepare("SELECT k FROM kv WHERE k LIKE 'memory:%'").all()) repos.add(String(row.k).slice(7))
  const rows: string[] = []
  for (const repo of repos) {
    if (query && repo !== query && basename(repo) !== query) continue
    const m = db.get<Memory | null>(memoryKey(repo), null)
    const tasks = db.tasks().filter(t => t.repo === repo)
    rows.push(repo + ' · ' + (m?.files.length || 0) + ' indexed files · ' + tasks.length + ' tasks · ' + (m?.updated || 'unscanned'))
    if (query) {
      rows.push(...(m?.notes || []).map(n => '  ' + n))
      for (const t of tasks) rows.push('  ' + t.id + ' ' + t.status + ' ' + t.title + ' · ' + sources(t).join(', '))
    }
  }
  return clean(rows.join('\n') || 'No project memory yet')
}

export function commitScan(db: Store, repo: string, plan: Plan, proposed: Task[], notes: string[], possible: string[], full: boolean) {
  const { memory, moved, removed, prior, before } = plan
  const byId = new Map(db.tasks().filter(t => t.repo === repo).map(t => [t.id, t]))
  const observed = new Set<string>()
  const mapped = (path: string) => moved.get(path) || path
  const affected = new Set<string>()
  const entries = new Map(memory.files.map(e => [e.path, e]))
  const counts = { added: 0, matched: 0, held: 0, moved: 0 }
  for (const old of byId.values()) {
    const paths = sources(old)
    const remaining = paths.filter(p => !removed.has(p)).map(mapped)
    const lost = paths.some(p => removed.has(p))
    const renamed = [...paths, ...(old.related || [])].some(p => moved.has(p))
    if (lost || renamed) {
      old.sources = remaining.length ? remaining : paths
      old.source = old.sources[0]
      old.related = old.related?.map(mapped)
      old.observedHead = memory.head
      if (renamed) { old.lastSeen = now(); counts.moved++ }
      db.save(old, renamed ? 'source moved' : 'source removed')
    }
    if (lost && !remaining.length) affected.add(old.id)
    const current = entries.get(old.source)
    if (current && current.local !== old.local) {
      old.local = current.local
      if (!old.local && old.status === 'held' && !old.reason && !old.suggested && old.risk !== 'high') old.status = 'queued'
      db.save(old, old.local ? 'local changes' : 'source committed')
    }
    // An unrelated insertion must not retire tasks omitted from a partial response.
    if (plan.changed.has(old.source)) {
      const key = before.get(old.source)?.lines?.[old.line - 1]
      const entry = entries.get(old.source)
      if (key && entry?.lines) {
        const index = entry.lines.indexOf(key)
        if (index < 0 && !remaining.some(p => p !== old.source && entries.has(p))) affected.add(old.id)
        else if (index >= 0 && index !== old.line - 1) {
          old.line = index + 1
          db.save(old, 'source line moved')
        }
      } else if (!entry?.relevant) affected.add(old.id)
    }
  }
  for (const t of proposed) {
    const old = byId.get(t.id)
    observed.add(t.id)
    const paths = [...new Set([t.source, ...(t.sources || []), ...(old ? sources(old) : [])].filter(p => !removed.has(p)))]
    const observation = {
      sources: paths, lastSeen: now(), observedHead: memory.head,
      aliases: [...new Set([...(old?.aliases || []), ...(old && old.title !== t.title ? [old.title, t.title] : [])])],
      related: [...new Set([...(old?.related || []), ...(t.related || [])])]
    }
    let next: Task
    if (!old) {
      next = { ...t, ...observation }
      counts.added++
    } else {
      counts.matched++
      if (['queued', 'held', 'stale'].includes(old.status)) {
        next = { ...old, ...t, ...observation, firstSeen: old.firstSeen, reason: t.reason }
        if (old.reason === 'prioritize') next.priority = 0
        if (old.reason === 'approve' && t.title === old.title && t.detail === old.detail && t.risk === old.risk) {
          next.status = 'queued'; next.reason = 'approve'
        }
        if (old.status === 'held' && old.reason && old.reason !== 'source removed') {
          next.status = 'held'; next.reason = old.reason
        }
        next.deps = [...new Set([...old.deps, ...t.deps])]
      } else {
        // Observations never restart, cancel, or replace work already undertaken.
        next = { ...old, ...observation }
      }
    }
    if (next.status === 'held') counts.held++
    db.save(next, old ? 'observed' : 'discovered')
    byId.set(next.id, next)
  }
  const visited = new Set<string>()
  function validate(id: string, stack = new Set<string>()) {
    if (visited.has(id)) return
    if (stack.has(id)) throw Error('Cyclic dependency after reconciliation')
    stack.add(id)
    for (const dep of byId.get(id)?.deps || []) validate(dep, stack)
    stack.delete(id); visited.add(id)
  }
  for (const id of observed) validate(id)
  for (const snapshot of prior) {
    const t = byId.get(snapshot.id)!
    const complete = possible.includes(t.id)
    if (!complete && observed.has(t.id)) continue
    if (!complete && !affected.has(t.id) && (!full || t.suggested)) continue
    if (!['queued', 'held', 'paused'].includes(t.status)) continue
    t.status = 'held'
    t.reason = complete ? 'Possibly implemented manually. Verify before marking done.' : 'Source changed or removed. Reassess before implementation.'
    db.save(t, 'reassess')
    counts.held++
  }
  memory.notes = [...new Set([...memory.notes, ...notes])].slice(-30)
  db.set(memoryKey(repo), memory)
  db.event('', repo, 'scan', { ...counts, head: memory.head, changes: plan.changes, notes })
  return counts
}
