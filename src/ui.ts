import { configureClaude } from './claude.ts'
import fs from 'node:fs'
import { basename } from 'node:path'
import { emitKeypressEvents, type Key } from 'node:readline'
import { spawn } from 'node:child_process'
import { Store, type Config, clean, doctor, installations, file, within, type Task, config, setProjects } from './core.ts'
import { refreshUsage, usageLines } from './quota.ts'
import { projectPaths } from './discovery.ts'
import { control } from './runner.ts'

function tail(path: string) {
  if (!fs.existsSync(path)) return ''
  const fd = fs.openSync(path, 'r')
  try {
    const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(size, 4096))
    fs.readSync(fd, b, 0, b.length, size - b.length)
    return clean(b.toString())
  } finally { fs.closeSync(fd) }
}
export function line(t: Task) {
  return [t.id, (t.skipped ? 'skipped/' + t.status : t.status).padEnd(10), 'P' + t.priority, t.effort, t.risk.padEnd(6), basename(t.repo), clean(t.title)].join('  ')
}
const views = ['Overview', 'Projects', 'Backlog', 'Agents', 'Worktrees', 'Review', 'Settings', 'Quota']
const paint = (n: number, s: string) => '\x1b[38;5;' + n + 'm' + s + '\x1b[0m'
const accent = (s: string) => paint(80, s)
const dim = (s: string) => paint(245, s)
const color = (s: string) => /^(?:failed|missing|error)|\b[1-9]\d* failed|  Missing|signed out|unknown/i.test(s) ? 203 : /review|ready|found/i.test(s) ? 114 : 252
const clip = (s: string, n: number) => s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s
// Measure plain labels before adding ANSI colors so shortcuts never split.
function shortcuts(width: number, labels: string[]) {
  const parts: string[] = []
  let used = 0
  for (const label of labels) {
    const split = label.indexOf(' ')
    const size = label.length + 2 + (parts.length ? 2 : 0)
    if (used + size > width) continue
    parts.push(accent('[' + label.slice(0, split) + ']') + paint(252, label.slice(split)))
    used += size
  }
  return parts.join('  ')
}
export function tui(db: Store, cfg: Config) {
  const { stdin, stdout } = process
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Use an interactive terminal or run quotamaxxer status')
  let tab = 0, index = 0, expanded = false, scroll = 0, message = '', confirm = '', length = 0
  let paths: string[] = []
  let selected: Task | undefined
  let providers = installations(cfg)
  async function refresh() {
    const current = cfg
    const results = await doctor(current)
    if (cfg === current) {
      providers = results
      if (tab === 7) await refreshUsage(db, current, results)
    }
  }
  const focus = new Map<number, string>()
  const exit = () => {
    stdout.write('\x1b[?25h\x1b[?1049l')
    stdin.setRawMode(false); stdin.pause()
    process.exit()
  }
  function launch(action: string) {
    if (db.busy()) throw Error('A worker is already running')
    if (db.paused()) throw Error('Press p to resume first')
    const fd = fs.openSync(file('scheduler.log'), 'a')
    try {
      const child = spawn(process.execPath, [process.argv[1], ...(action === 'deep' ? ['scan', '--deep'] : action === 'scan' ? ['scan'] : ['run', '--now'])],
        { detached: true, stdio: ['ignore', fd, fd] })
      child.unref()
      message = 'Started ' + action + ' · watch Agents for progress'
    } finally { fs.closeSync(fd) }
  }
  function draw() {
    const w = Math.max(16, stdout.columns - 3), h = Math.max(1, stdout.rows - 12)
    const tasks = db.tasks(), running = tasks.filter(t => t.status === 'running')
    const busy = db.busy(), activity = busy ? db.get('activity', 'Starting') : 'Idle'
    const state = db.paused() ? 'PAUSED' : busy ? 'ACTIVE' : within(cfg) ? 'IN WINDOW' : 'STANDBY'
    const agents = providers.filter(a => a.enabled).map(a => {
      const until = db.get('limit:' + a.name, 0), worker = db.get<{ pid: number, log: string } | null>('worker:' + a.name, null)
      const title = running.find(t => t.provider === a.name)?.title
      return {
        text: a.name.padEnd(15) + (busy && worker ? '● ' + (title || (activity.startsWith(a.name + ' reviewing ') ? 'Reviewing changes' : 'Scanning projects')) : !a.path ? 'Missing' :
          until > Date.now() ? 'Cooling until ' + new Date(until).toLocaleTimeString() : a.auth), log: busy ? worker?.log : undefined
      }
    })
    let header = ''
    let list: Task[] = [], rows: string[] = []
    if (tab === 0) {
      rows = ['WORK QUEUE', ['queued', 'running', 'review', 'held', 'paused', 'failed'].map(s => tasks.filter(t => !t.skipped && t.status === s).length + ' ' + s).join('   '),
        '', 'PROVIDERS', ...agents.map(a => a.text), '', 'RECENT ACTIVITY',
        ...tasks.sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 6).map(t => t.status.padEnd(12) + t.title)]
      if (!tasks.length) rows.push('No tasks yet. Press s to scan projects with AI.')
    } else if (tab === 1) {
      const projects = new Map(db.projects().map(p => [p.repo, p]))
      rows = paths.map(path => {
        const p = projects.get(path), skipped = cfg.exclude.includes(path)
        const status = skipped ? 'Excluded' : p ? p.count + ' items · ' + p.status : 'Not scanned'
        return (skipped ? '[ ] ' : '[✓] ') + basename(path) + '  ·  ' + status + '  ·  ' + path
      })
      if (!rows.length) rows.push('No repositories found. Check roots and exclusions in Settings.')
    } else if (tab === 3) rows = agents.map(a => a.text)
    else if (tab === 7) rows = usageLines(db, cfg, true)
    else if (tab === 6) rows = ['CONFIGURATION', file('config.json'), 'Edit this file to change settings for the next run.', '',
      'Roots    ' + cfg.roots.join(', '), 'Exclude  ' + (cfg.exclude.join(', ') || 'none'),
      'Window   ' + cfg.start + ' – ' + cfg.end, 'Workers  ' + cfg.parallel, 'Timeout  ' + cfg.timeout_minutes + ' min',
      'Cooldown ' + cfg.cooldown_minutes + ' min', '', ...providers.map(a => a.text)]
    else {
      list = tasks.filter(t => tab === 2 ? !['stale', 'done'].includes(t.status) : tab === 4 ? !!t.tree : ['review', 'failed', 'done'].includes(t.status))
      if (tab === 4) {
        const projectWidth = Math.min(26, Math.floor(w / 4))
        const fullPath = list.every(t => (t.tree?.length || 0) + projectWidth + 36 <= w)
        const treeWidth = list.reduce((n, t) => Math.max(n, (fullPath ? t.tree! : basename(t.tree!)).length), 8)
        const columns = (project: string, status: string, tree: string, title: string) =>
          [clip(project, projectWidth).padEnd(projectWidth), status.padEnd(10), tree.padEnd(treeWidth), title].join('  ')
        header = dim('  ' + columns('PROJECT', 'STATUS', 'WORKTREE', 'TASK'))
        rows = list.map(t => columns(basename(t.repo), t.skipped ? 'skipped' : t.status, fullPath ? t.tree! : basename(t.tree!), t.title))
      } else rows = list.map(line)
    }
    const focused = focus.get(tab)
    if (focused) {
      const next = list.findIndex(t => t.id === focused)
      if (next < 0) expanded = false
      else index = next
    }
    length = rows.length
    index = Math.max(0, Math.min(index, length - 1))
    selected = list[index]
    if (selected) focus.set(tab, selected.id)
    const t = selected
    let body: string[] = []
    if (expanded && t) {
      const detail = [t.title, line(t), t.repo, t.source + ':' + t.line + (t.local ? ' · local-only' : t.suggested ? ' · AI suggestion' : ''), t.detail,
      'First seen ' + (t.firstSeen || t.updated) + ' · Last observed ' + (t.lastSeen || t.updated),
      'Sources ' + (t.sources || [t.source]).join(', '), t.parent ? 'Follow-up to ' + t.parent : '',
      'Depends on ' + (t.deps.join(', ') || 'nothing'), t.reason || '', t.tree || '', t.changes || '',
      t.status === 'running' && t.log ? tail(t.log) : t.output || '', t.feedback || ''].join('\n')
      const lines = clean(detail).split('\n').flatMap(l => l.match(new RegExp('.{1,' + w + '}', 'gu')) || [''])
      scroll = Math.min(scroll, Math.max(0, lines.length - h))
      body = lines.slice(scroll, scroll + h)
    } else {
      const start = Math.max(0, index - h + 1)
      body = rows.slice(start, start + h).map((s, i) => {
        const text = clip(clean(s).replace(/\n/g, ' '), w - 3)
        return i + start === index && tab !== 0 ? accent('› ' + text) : paint(color(text), '  ' + text)
      })
      if (tab === 3) {
        const log = agents[index]?.log || file('scheduler.log')
        body.push('', dim('LIVE LOG  ' + basename(log)), ...tail(log).split('\n').slice(-Math.max(1, h - body.length - 2)).map(l => clip(l, w)))
      }
    }
    if (!body.length) body.push(dim('  Nothing here yet'))
    const navigation = expanded
      ? ['Esc back to ' + views[tab], '↑↓ scroll', 'Tab switch', 'q quit']
      : ['↑↓ select', ...(t ? ['Enter details'] : []), 'Tab switch', 'q quit', '1–8 views']
    const actions = tab === 1 ? ['Space toggle', 'a enable all', 'n disable all']
      : tab === 7 ? ['c enable Claude quota in user settings']
      : t ? [...(tab === 4 ? ['w delete tree', 'X discard tree', 'd merged'] : tab === 2 ? [t.skipped ? 'k unskip' : 'k skip'] : []), 'a approve', '! prioritize', 'x cancel', 't retry', ...(tab === 4 ? [] : ['d merged'])] : []
    const screen = [
      accent(' QUOTAMAXXER') + '   ' + paint(db.paused() ? 215 : 114, state) + '   ' + dim(cfg.start + ' – ' + cfg.end + '  ·  ' + running.length + '/' + cfg.parallel + ' workers'),
      dim('─'.repeat(w)), views.map((v, i) => i === tab ? accent((i + 1) + ' ' + v) : dim((i + 1) + ' ' + v)).join('  '),
      ' ' + clip(clean(activity), w - 1), expanded ? '' : header, ...body.slice(0, h), ...Array(Math.max(0, h - body.length)).fill(''),
      dim('─'.repeat(w)), paint(215, clip(confirm ? 'Confirm ' + confirm + '?' : clean(message), w)),
      shortcuts(w, confirm ? ['y confirm', 'Esc cancel'] : navigation),
      confirm ? '' : shortcuts(w, actions),
      confirm ? '' : shortcuts(w, ['s scan', 'D deep scan', 'r run now', db.paused() ? 'p resume' : 'p pause'])
    ]
    if (stdout.columns < 108) screen[2] = views.map((v, i) => i === tab ? accent((i + 1) + ' ' + v) : dim(String(i + 1))).join('  ')
    if (stdout.columns < 65 || stdout.rows < 14) {
      stdout.write('\x1b[HResize to 65 × 14 or larger. q closes.\x1b[J')
      return
    }
    stdout.write('\x1b[H' + screen.slice(0, stdout.rows - 1).map(l => l + '\x1b[K').join('\r\n') + '\x1b[J')
  }
  function render() { try { draw() } catch (e) { message = String(e) } }
  emitKeypressEvents(stdin)
  stdin.setRawMode(true); stdin.resume()
  stdout.write('\x1b[?1049h\x1b[?25l')
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, exit)
  stdin.on('keypress', (s: string, k: Key) => {
    if (s === 'q' || k.ctrl && k.name === 'c') exit()
    try {
      message = ''
      if (confirm) {
        const [action, id] = confirm.split(' ')
        confirm = ''
        if (s === 'y') {
          if (action === 'enable') message = configureClaude(true)
          else if (id) control(db, id, action); else launch(action)
        }
      } else if (k.name === 'tab' || /^[1-8]$/.test(s)) {
        tab = k.name === 'tab' ? (tab + (k.shift ? 7 : 1)) % 8 : Number(s) - 1
        expanded = false; index = 0; cfg = config()
        if (tab === 1) paths = projectPaths(cfg)
        if (tab === 3 || tab === 6 || tab === 7) void refresh()
      } else if (k.name === 'return' || k.name === 'escape') {
        expanded = k.name === 'return' && !!selected && !expanded; scroll = 0
      } else if (k.name === 'up' || k.name === 'down') {
        const delta = k.name === 'up' ? -1 : 1
        if (expanded) scroll = Math.max(0, scroll + delta)
        else {
          focus.delete(tab)
          index = Math.max(0, Math.min(length - 1, index + delta))
        }
      } else if (tab === 1 && paths.length && (k.name === 'space' || s === 'a' || s === 'n')) {
        const single = k.name === 'space'
        const enabled = single ? cfg.exclude.includes(paths[index]) : s === 'a'
        cfg = setProjects(single ? [paths[index]] : paths, enabled)
        message = 'Saved · applies to the next scan or run'
      } else if (tab === 7 && s === 'c') confirm = 'enable Claude quota in user settings'
      else if (s === 'p') db.pause(!db.paused())
      else if (s === 'D') confirm = 'deep'
      else if (s === 's' || s === 'r') confirm = s === 's' ? 'scan' : 'run'
      else if (selected) {
        const action = ({ a: 'approve', t: 'retry', x: 'cancel', d: 'done', '!': 'prioritize' } as Record<string, string>)[s]
        if (tab === 2 && s === 'k') confirm = (selected.skipped ? 'unskip ' : 'skip ') + selected.id
        else if (tab === 4 && s === 'w') confirm = 'delete-tree ' + selected.id
        else if (tab === 4 && s === 'X') confirm = 'discard-tree ' + selected.id + ' LOSE edits + ignored files'
        else if (action) confirm = action + ' ' + selected.id
      }
    } catch (e) { message = String(e) }
    render()
  })
  render(); setInterval(render, 750)
  void refresh(); setInterval(refresh, 60000)
}
