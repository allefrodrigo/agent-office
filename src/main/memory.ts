import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import type { IdleSession, MemoryView, OpenApp } from '@shared/types'
import { childrenOf, isClaude, parsePs, type PsRow, sessionOf, subtree } from './backstage/procs'

// "Liberar RAM": what can really give memory back. Idle agents' CLIs (closed, the conversation is
// resumed on the next message) and big apps (asked to quit). No "purge": macOS frees its cache by itself.

/** Apps smaller than this are not worth closing. */
const MIN_APP_BYTES = 150 * 1024 * 1024
const MAX_APPS = 8

const exec = (cmd: string, args: string[], timeout: number): Promise<string> =>
  new Promise((done, fail) => execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out, stderr) => (err ? fail(new Error(String(stderr).trim() || err.message)) : done(String(out)))))

/** Memory of each idle session: its CLI and all below it. */
export function idleSessions(agents: { id: string; name: string; sessionId?: string }[], rows: PsRow[]): IdleSession[] {
  const kids = childrenOf(rows)
  const clis = new Map(rows.filter((r) => isClaude(r.args)).map((r) => [sessionOf(r.args), r]))
  return agents.map((a) => {
    const cli = a.sessionId ? clis.get(a.sessionId) : undefined
    return { agentId: a.id, name: a.name, ...(cli ? { mem: subtree(cli, kids).reduce((n, r) => n + r.rss, 0) * 1024 } : {}) }
  })
}

/** Open apps of the Applications folders, helpers summed into the app; `own` (this app) is left out. */
export function openApps(rows: PsRow[], home: string, own: string): OpenApp[] {
  const mem = new Map<string, number>()
  for (const r of rows) {
    // The outermost .app: helpers live in bundles inside it.
    const path = /^(\/.*?\.app)\//.exec(r.args)?.[1]
    if (!path || own.startsWith(`${path}/`) || !(path.startsWith('/Applications/') || path.startsWith(`${home}/Applications/`))) continue
    mem.set(path, (mem.get(path) ?? 0) + r.rss * 1024)
  }
  return [...mem]
    .map(([path, bytes]) => ({ path, name: path.slice(path.lastIndexOf('/') + 1, -'.app'.length), mem: bytes }))
    .filter((a) => a.mem >= MIN_APP_BYTES)
    .sort((a, b) => b.mem - a.mem)
    .slice(0, MAX_APPS)
}

const table = async (): Promise<PsRow[]> =>
  process.platform === 'win32' ? [] : parsePs(await exec('ps', ['-axo', 'pid=,ppid=,etime=,%cpu=,rss=,args='], 4000), Date.now())

const appsOf = (rows: PsRow[]) => (process.platform === 'darwin' ? openApps(rows, homedir(), process.execPath) : [])

export async function memoryView(agents: { id: string; name: string; sessionId?: string }[]): Promise<MemoryView> {
  const rows = await table()
  return { idle: idleSessions(agents, rows), apps: appsOf(rows) }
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
