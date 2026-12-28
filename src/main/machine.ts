import { execFile } from 'node:child_process'
import { cpus, homedir } from 'node:os'
import type { IdleSession, MachineView, OpenApp, WorkingSession } from '@shared/types'
import { childrenOf, isClaude, parsePs, type PsRow, sessionOf, subtree } from './backstage/procs'

// "Liberar RAM": what can really give memory back. Idle agents' CLIs (closed, the conversation is
// resumed on the next message) and big apps (asked to quit). No "purge": macOS frees its cache by itself.
// "Liberar CPU" lists who is using it: agents at work and apps (background processes come from Bastidores).

interface Listed {
  id: string
  name: string
  sessionId?: string
}

/** Apps smaller than this are not worth closing. */
const MIN_APP_BYTES = 150 * 1024 * 1024
/** Nor the ones using less than this, in % of the whole machine. */
const MIN_APP_CPU = 0.5
const MAX_APPS = 8

const exec = (cmd: string, args: string[], timeout: number): Promise<string> =>
  new Promise((done, fail) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out, stderr) => (err ? fail(new Error(String(stderr).trim() || err.message)) : done(String(out)))))

/** Memory of each idle session: its CLI and all below it. */
export function idleSessions(agents: Listed[], rows: PsRow[]): IdleSession[] {
  const tree = treeOf(rows)
  return agents.map((a) => {
    const mine = tree(a)
    return { agentId: a.id, name: a.name, ...(mine ? { mem: mine.reduce((n, r) => n + r.rss, 0) * 1024 } : {}) }
  })
}

/** CPU of each agent at work: its CLI and all below it. The busiest first. */
export function workingSessions(agents: Listed[], rows: PsRow[], cores: number): WorkingSession[] {
  const tree = treeOf(rows)
  return agents
    .map((a) => {
      const mine = tree(a)
      return { agentId: a.id, name: a.name, ...(mine ? { cpu: share(mine.reduce((n, r) => n + r.cpu, 0), cores) } : {}) }
    })
    .sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0))
}

/** ps counts % of one core; the office shows % of the whole machine. */
const share = (cpu: number, cores: number) => Math.round((cpu / cores) * 10) / 10

/** Finds an agent's CLI and every process below it. */
function treeOf(rows: PsRow[]): (a: Listed) => PsRow[] | undefined {
  const kids = childrenOf(rows)
  const clis = new Map(rows.filter((r) => isClaude(r.args)).map((r) => [sessionOf(r.args), r]))
  return (a) => {
    const cli = a.sessionId ? clis.get(a.sessionId) : undefined
    return cli && subtree(cli, kids)
  }
}

/** Open apps of the Applications folders, helpers summed into the app; `own` (this app) is left out. */
export function openApps(rows: PsRow[], home: string, own: string, cores: number): OpenApp[] {
  const sums = new Map<string, { mem: number; cpu: number }>()
  for (const r of rows) {
    // The outermost .app: helpers live in bundles inside it.
    const path = /^(\/.*?\.app)\//.exec(r.args)?.[1]
    if (!path || own.startsWith(`${path}/`) || !(path.startsWith('/Applications/') || path.startsWith(`${home}/Applications/`))) continue
    const sum = sums.get(path) ?? { mem: 0, cpu: 0 }
    sums.set(path, { mem: sum.mem + r.rss * 1024, cpu: sum.cpu + r.cpu })
  }
  return [...sums].map(([path, s]) => ({ path, name: path.slice(path.lastIndexOf('/') + 1, -'.app'.length), mem: s.mem, cpu: share(s.cpu, cores) }))
}

/** The apps worth closing for memory, and for CPU. */
export const biggest = (apps: OpenApp[]) => apps.filter((a) => a.mem >= MIN_APP_BYTES).sort((a, b) => b.mem - a.mem).slice(0, MAX_APPS)
export const busiest = (apps: OpenApp[]) => apps.filter((a) => a.cpu >= MIN_APP_CPU).sort((a, b) => b.cpu - a.cpu).slice(0, MAX_APPS)

const table = async (): Promise<PsRow[]> =>
  process.platform === 'win32' ? [] : parsePs(await exec('ps', ['-axo', 'pid=,ppid=,etime=,%cpu=,rss=,args='], 4000), Date.now())

const coreCount = () => cpus().length || 1
const appsOf = (rows: PsRow[]) => (process.platform === 'darwin' ? openApps(rows, homedir(), process.execPath, coreCount()) : [])

export async function machineView(idle: Listed[], working: Listed[]): Promise<MachineView> {
  const rows = await table()
  const apps = appsOf(rows)
  return { idle: idleSessions(idle, rows), working: workingSessions(working, rows, coreCount()), apps: biggest(apps), busyApps: busiest(apps) }
}

/**
 * Asks an app to quit, as ⌘Q does: it may ask about unsaved work, and may stay open. Only an app
 * found open right now. The path goes as an argument, never inside the script.
 */
export async function quitOpenApp(path: string): Promise<void> {
  if (!appsOf(await table()).some((a) => a.path === path)) throw new Error('Esse app não está mais aberto.')
  try {
    await exec('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'ignoring application responses', '-e', 'tell application (item 1 of argv) to quit', '-e', 'end ignoring', '-e', 'end run', '--', path], 60_000)
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    if (/-1743|not authori[sz]ed/i.test(text)) throw new Error('O macOS não deixou o Agent Office fechar outros apps. Libere em Ajustes › Privacidade e Segurança › Automação.', { cause: err })
    throw new Error(`Não consegui pedir para o app fechar: ${text}`, { cause: err })
  }
}
