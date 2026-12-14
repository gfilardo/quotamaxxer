import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { home } from './core.ts'

const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
const marker = '# quotamaxxer claude quota v1\n'
const separator = '\n# original status line\n'

export function configureClaude(install: boolean) {
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const path = join(dir, 'settings.json')
  const exists = fs.existsSync(path)
  if (exists && !fs.lstatSync(path).isFile()) throw Error('Expected a regular file at ' + path)
  const raw = exists ? fs.readFileSync(path, 'utf8') : '{}'
  const settings = JSON.parse(raw)
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('Invalid settings at ' + path)
  const line = settings.statusLine
  if (line !== undefined && (line?.type !== 'command' || typeof line.command !== 'string'))
    throw Error('Unsupported status line. Settings unchanged.')
  const command: string = line?.command ?? ''
  const installed = command.startsWith(marker)
  if (!install && !installed) return 'Claude quota integration is already disabled.'
  const split = command.indexOf(separator)
  const original = installed ? (split < 0 ? undefined : command.slice(split + separator.length, -2)) : line?.command
  if (install) {
    const cli = [process.execPath, '--disable-warning=ExperimentalWarning', fs.realpathSync(process.argv[1])].map(quote).join(' ')
    const importer = 'QM_HOME=' + quote(home) + ' ' + cli + ' usage --claude-stdin'
    const script = original === undefined
      ? importer + ' --display'
      : 'qm_input=$(cat)\nprintf "%s" "$qm_input" | ' + importer + ' 2>/dev/null || true\nprintf "%s" "$qm_input" | (' + separator + original + '\n)'
    settings.statusLine = { ...line, type: 'command', command: marker + script }
  } else if (original === undefined) delete settings.statusLine
  else settings.statusLine.command = original
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path + '.qm-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' })
  try {
    if (exists ? fs.readFileSync(path, 'utf8') !== raw : fs.existsSync(path)) throw Error('Claude settings changed. Retry.')
    fs.renameSync(tmp, path)
  } finally { fs.rmSync(tmp, { force: true }) }
  return install ? 'Claude quota enabled. Restart Claude Code to receive usage updates.' : 'Claude quota integration removed.'
}
