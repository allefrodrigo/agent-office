import { realpathSync } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { baseName, fileKind, isMedia, mediaPathsIn, touchedFiles } from '@shared/computer'
import type { AgentSummary, ComputerEntry, ComputerFile, ComputerItem } from '@shared/types'
import { fileDiff, insideRoot, repoRoot } from '../git'
import { git, zsplit } from '../git/run'

/**
 * The files of the agent's computer. The page asks by path, so every path is checked here: it
 * must be inside the folder the agent works in, or be a file its own transcript says it used
 * (a screenshot in /tmp). Links are followed before the check, never after it. Read only.
 */

const MAX_TEXT = 1024 * 1024
const MAX_ENTRIES = 2000
const MAX_CHANGES = 500
const MAX_MEDIA = 200
/** Never listed: git's own store, and the noise of the systems. */
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db'])

/** Where the agent works: its copy of the repo, or the folder it was called in. */
export const rootOf = (a: Pick<AgentSummary, 'cwd' | 'worktree'>): string => a.worktree?.path ?? a.cwd

/**
 * An absolute path on this machine's own disk; null for the rest. A network path (\\server\share)
 * named in an agent's output would make Windows send the user's credentials to that server.
 */
export function localPath(path: string, base?: string): string | null {
  if (!path || path.length > 4096 || path.includes('\0') || /^(\\\\|\/\/)/.test(path)) return null
  const abs = isAbsolute(path) ? resolve(path) : base ? resolve(base, path) : null
  return abs && !/^\\\\/.test(abs) ? abs : null
}

const within = (root: string, path: string): boolean => {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/** The real path of something the screen may show, or an error a person can read. */
export async function allowed(root: string, path: string, items: ComputerItem[]): Promise<string> {
  const abs = localPath(path, root)
  if (!abs) throw new Error('Caminho inválido.')
  const real = await realpath(abs).catch(() => null)
  if (!real) throw new Error('Esse arquivo não existe mais.')
  if (real.split(sep).includes('.git')) throw new Error('A pasta interna do git não abre aqui.')
  const realRoot = await realpath(root).catch(() => root)
  if (within(realRoot, real)) return real
  // compared by the path the transcript gave: a link swapped in the project later does not count
  if (items.some((i) => (i.kind === 'write' || i.kind === 'read') && localPath(i.path) === abs)) return real
  throw new Error('Esse arquivo está fora da pasta do agente.')
}

export async function listDir(root: string, path: string | undefined): Promise<ComputerEntry[]> {
  const dir = await allowed(root, path || root, [])
  const names = await readdir(dir, { withFileTypes: true }).catch(() => {
    throw new Error('Não consegui abrir essa pasta.')
  })
  const shown = names.filter((d) => !HIDDEN.has(d.name)).slice(0, MAX_ENTRIES)
  const out = await Promise.all(
    shown.map(async (d): Promise<ComputerEntry | null> => {
      // the path as asked, not the real one: a folder reached by a link keeps its place in the tree
      const full = join(path ? resolve(root, path) : root, d.name)
      const st = await stat(full).catch(() => null)
      return st && (st.isFile() || st.isDirectory()) ? { name: d.name, path: full, dir: st.isDirectory(), size: st.size, modified: st.mtimeMs } : null
    }),
  )
  return out.filter((e) => e !== null).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }))
}

export async function readComputerFile(root: string, path: string, items: ComputerItem[]): Promise<ComputerFile> {
  const real = await allowed(root, path, items)
  const st = await stat(real)
  if (!st.isFile()) throw new Error('Isso é uma pasta.')
  const file: ComputerFile = { path: localPath(path, root)!, name: baseName(path), size: st.size, modified: st.mtimeMs, kind: fileKind(path) }
  if (file.kind !== 'text' && file.kind !== 'markdown') return file
  const fh = await open(real, 'r')
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_TEXT))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    const data = buf.subarray(0, bytesRead)
    if (data.subarray(0, 8192).includes(0)) return { ...file, kind: 'binary' }
    return { ...file, text: data.toString('utf8'), ...(st.size > MAX_TEXT ? { cut: true } : {}) }
  } finally {
    await fh.close()
  }
}

/** What the agent's folder has that its starting point did not: its branch's base, or the last commit. */
export async function listChanges(agent: Pick<AgentSummary, 'cwd' | 'worktree'>): Promise<ComputerEntry[]> {
  const root = rootOf(agent)
  const repo = await repoRoot(root)
  if (!repo) return []
  const status = new Map<string, ComputerEntry['status']>()
  const since = agent.worktree?.base && /^[0-9a-f]{40,64}$/.test(agent.worktree.base) ? agent.worktree.base : 'HEAD'
  // an empty repo has no HEAD: only the untracked list then
  const tracked = zsplit(await git(repo, ['diff', '--name-status', '-z', '--no-renames', since]).catch(() => ''))
  for (let i = 0; i + 1 < tracked.length; i += 2) status.set(tracked[i + 1], tracked[i] === 'A' ? 'added' : tracked[i] === 'D' ? 'deleted' : 'modified')
  for (const p of zsplit(await git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).catch(() => ''))) status.set(p, 'added')
  const base = realOr(root)
  const out: ComputerEntry[] = []
  for (const [rel, s] of status) {
    const full = join(repo, rel)
    // the agent may work in a subfolder of the repo: the rest is not its folder
    if (!within(base, full)) continue
    const st = s === 'deleted' ? null : await stat(full).catch(() => null)
    if (s !== 'deleted' && !st?.isFile()) continue
    // back to the root as the agent knows it (git answers with the real path)
    out.push({ name: basename(rel), path: join(root, relative(base, full)), dir: false, size: st?.size, modified: st?.mtimeMs, status: s })
    if (out.length >= MAX_CHANGES) break
  }
  return out.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0) || a.path.localeCompare(b.path))
}

const realOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Unified diff of one file, from the same starting point as listChanges. */
export async function changeDiff(agent: Pick<AgentSummary, 'cwd' | 'worktree'>, path: string): Promise<string> {
  const root = rootOf(agent)
  const abs = localPath(path, root)
  const repo = await repoRoot(root)
  if (!repo) throw new Error('Essa pasta não usa git, então não há versão anterior para comparar.')
  // git names files from the repo's real path; the agent's folder may be reached by a link
  const inRepo = abs && within(root, abs) ? relative(repo, join(realOr(root), relative(root, abs))) : ''
  if (!insideRoot(repo, inRepo)) throw new Error('Esse arquivo está fora da pasta do agente.')
  const entry = (await listChanges(agent)).find((e) => e.path === abs)
  if (!entry) return ''
  const head = agent.worktree?.base ?? (await git(repo, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim()
  return fileDiff({ git: true, root: repo, head: head || undefined, files: [{ path: inRepo, status: entry.status ?? 'modified' }] }, inRepo)
}

/** Pictures, videos and audio the agent made, read or named, newest first. */
export async function listMedia(agent: Pick<AgentSummary, 'cwd' | 'worktree'>, items: ComputerItem[]): Promise<ComputerEntry[]> {
  const root = rootOf(agent)
  const paths = new Set<string>()
  const add = (p: string) => {
    const abs = localPath(p, root)
    if (abs && isMedia(abs)) paths.add(abs)
  }
  for (const c of await listChanges(agent)) if (c.status !== 'deleted') add(c.path)
  for (const f of touchedFiles(items)) add(f.path)
  for (const it of items) {
    if (it.kind === 'command') mediaPathsIn(it.command + '\n' + it.output).forEach(add)
    else if ((it.kind === 'say' && !it.mine) || it.kind === 'tool') mediaPathsIn(it.kind === 'say' ? it.text : it.output).forEach(add)
  }
  const out = await Promise.all(
    [...paths].slice(0, 1000).map(async (path): Promise<ComputerEntry | null> => {
      const st = await stat(path).catch(() => null)
      return st?.isFile() && st.size > 0 ? { name: basename(path), path, dir: false, size: st.size, modified: st.mtimeMs } : null
    }),
  )
  return out
    .filter((e) => e !== null)
    .sort((a, b) => b.modified! - a.modified!)
    .slice(0, MAX_MEDIA)
}
