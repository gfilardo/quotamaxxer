#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { configureClaude } from './claude.ts'
import fs from 'node:fs'
import { Command } from 'commander'
import { Store, home, defaults, file, config, doctor, clean } from './core.ts'
import { refreshUsage, parseQuota, saveReading, usageLines } from './quota.ts'
import { plan, memoryReport } from './memory.ts'
import { Pool } from './agents.ts'
import { repos, collect, preview } from './discovery.ts'
import { work, control, review, schedule } from './runner.ts'
import { tui, line } from './ui.ts'

const cli = new Command().name('quotamaxxer').description('Discover, schedule and review local coding tasks').version('0.4.0')
cli.action(() => tui(new Store(), config()))
cli.command('init').description('Create configuration if absent').action(() => {
  fs.mkdirSync(home, { recursive: true })
  if (!fs.existsSync(file('config.json'))) fs.writeFileSync(file('config.json'), JSON.stringify(defaults, null, 2) + '\n', { flag: 'wx' })
  console.log(file('config.json'))
})
cli.command('doctor').description('Check agent installation and login status').option('--paths-only', 'Skip login checks').action(async opts => {
  for (const result of await doctor(config(), !opts.pathsOnly)) {
    console.log(result.text)
    if (result.enabled && (!result.path || ['Signed out', 'Unknown'].includes(result.auth))) process.exitCode = 1
  }
})
cli.command('claude-quota <action>').description('Install or uninstall Claude Code status-line quota reporting')
  .action(action => {
    if (!['install', 'uninstall'].includes(action)) throw Error('Choose install or uninstall')
    console.log(configureClaude(action === 'install'))
  })
cli.command('usage').description('Check quota windows and routing history')
  .option('--history', 'Include recent measurements and outcomes').option('--cached', 'Do not contact providers')
  .option('--display', 'Show imported Claude limits in the status line')
  .option('--claude-stdin', 'Import Claude status-line JSON from stdin').action(async opts => {
    if (opts.claudeStdin) {
      const raw = JSON.parse(fs.readFileSync(0, 'utf8'))
      if (!raw?.rate_limits || !Object.values(raw.rate_limits).some(Boolean)) return
      const reading = parseQuota('claude', raw)
      saveReading(new Store(), 'claude', reading)
      if (opts.display) console.log(reading.windows.map(w =>
        clean(w.label.replace('five_hour', '5h').replace('seven_day', '7d')) + ' ' + Number(w.left.toFixed(1)) + '% left').join(' · '))
      return
    }
    const db = new Store(), c = config()
    if (!opts.cached) await refreshUsage(db, c, await doctor(c), true)
    console.log(usageLines(db, c, opts.history).join('\n'))
  })
cli.command('memory [project]').description('Show indexed projects, durable notes and linked tasks').action(project => {
  console.log(memoryReport(new Store(), project))
})
cli.command('history [id]').description('Trace scans or one task across its lifetime').action(id => {
  console.log(new Store().history(id))
})
cli.command('scan').description('Build the backlog using AI').option('--local', 'Preview inputs without an agent or database')
  .option('--quick', 'Alias for --local').option('--deep', 'Investigate an isolated project copy with AI')
  .option('--dry-run', 'Plan incremental discovery without writes or model calls')
  .option('--full', 'Reconcile every eligible file').option('--refresh', 'Bypass discovery cache').action(async opts => {
    const c = config()
    if (opts.deep && (opts.local || opts.quick)) throw Error('Choose quick or deep discovery')
    if (opts.dryRun) {
      const db = new Store(true)
      for (const path of repos(c)) {
        try {
          const deep = opts.deep || c.deepScanIntervalDays > 0 && Date.now() - db.get('deep:' + path, 0) >= c.deepScanIntervalDays * 86400000
          const ctx = plan(db, path, deep || opts.full || opts.refresh)
          console.log(clean(path), deep ? 'deep' : ctx.batches.length + ' AI batches', ctx.memory.files.length, 'files', ctx.changes.length, 'changes')
          for (const change of ctx.changes) console.log('  ' + clean(change))
        } catch (e) { console.error(path, 'Skipped:', clean(String(e)).split('\n')[0]) }
      }
      return
    }
    if (opts.local || opts.quick) {
      let count = 0
      for (const path of repos(c)) {
        try {
          const rows = preview(path, collect(path).docs)
          for (const row of rows) console.log(row)
          count += rows.length
        } catch (e) { console.error(path, clean(String(e)).slice(0, 180)) }
      }
      console.log(count, 'candidate lines · offline preview')
      return
    }
    const db = new Store()
    await work(new Pool(db, c), 'scan', true, opts.refresh || opts.full || opts.deep, false, opts.deep)
    for (const t of db.tasks()) if (!['done', 'stale'].includes(t.status)) console.log(line(t))
  })
cli.command('run').description('Scan and implement eligible tasks').option('--now', 'Override hours')
  .option('--force', 'Alias for --now').option('--backlog-only', 'Skip discovery').action(async opts => {
    await work(new Pool(new Store(), config()), 'run', opts.now || opts.force, false, opts.backlogOnly)
  })
for (const action of ['install', 'uninstall', 'pause', 'resume', 'status', 'review', 'backlog']) {
  cli.command(action).action(() => {
    const db = new Store()
    if (action === 'install' || action === 'uninstall') schedule(action === 'install')
    if (action === 'pause' || action === 'resume') {
      db.pause(action === 'pause')
      console.log(db.paused() ? 'Pause requested' : 'Enabled for next run')
    }
    if (action === 'status') {
      const c = config()
      console.log(db.paused() ? 'Paused' : 'Enabled', c.start, c.end, db.busy() ? db.get('activity', 'Starting') : 'Idle')
      for (const p of Object.keys(c.providers)) {
        const until = db.get('limit:' + p, 0)
        if (until > Date.now()) console.log(p, 'cooldown until', new Date(until).toLocaleString())
      }
    }
    if (action === 'review') console.log(review(db))
    if (action === 'backlog' || action === 'status') for (const t of db.tasks()) if (t.status !== 'stale') console.log(line(t), t.provider || '', clean(t.reason || ''))
  })
}
for (const action of ['skip', 'unskip', 'delete-tree', 'retry', 'approve', 'prioritize', 'cancel', 'done']) {
  cli.command(action + ' <id>').action(id => { control(new Store(), id, action); console.log(action, id) })
}
cli.command('discard-tree <id>').requiredOption('--yes', 'Discard all uncommitted files, including ignored files')
  .action(id => { control(new Store(), id, 'discard-tree'); console.log('discard-tree', id) })
cli.parseAsync().catch(e => { console.error(clean(String(e))); process.exitCode = 1 })
