import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { FolderView } from '@shared/mobile'
import { localPath } from '../fs-safe'

const MAX_FOLDERS = 1_000

/** The folders inside one folder of this computer, for the picker on the phone. Names only: no file shows. */
export async function folderView(raw: string, places?: FolderView['places']): Promise<FolderView> {
  // A network path (\\server\share) is refused before any disk call (see creative/protocol.ts).
  const safe = isAbsolute(raw) ? localPath(raw) : null
  if (!safe) throw new Error('Essa pasta não é deste computador.')
  const path = resolve(safe)
  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new Error(`Não consegui abrir ${basename(path) || path}. Confira a permissão da pasta.`)
  })
  const folders: FolderView['folders'] = []
  for (const e of entries) {
    if (e.name.startsWith('.') || folders.length >= MAX_FOLDERS) continue
    const at = join(path, e.name)
    const dir = e.isDirectory() || (e.isSymbolicLink() && (await stat(at).then((s) => s.isDirectory(), () => false)))
    if (dir) folders.push({ name: e.name, path: at })
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }))
  const parent = dirname(path)
  return { path, ...(parent === path ? {} : { parent }), folders, ...(places ? { places } : {}) }
}

/** Where the picker opens: the folder asked for, or the home. */
export async function firstFolder(asked: string | undefined, floors: { name: string; cwd: string }[]): Promise<FolderView> {
  const places = [{ name: 'Pasta pessoal', path: homedir() }, ...floors.map((f) => ({ name: f.name, path: f.cwd }))]
  if (asked) {
    try {
      return await folderView(asked, places)
    } catch {
      // the folder is gone: start at home
    }
  }
  return folderView(homedir(), places)
}
