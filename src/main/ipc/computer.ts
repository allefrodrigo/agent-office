import { ipcMain, shell } from 'electron'
import { z } from 'zod'
import type { AgentSummary } from '@shared/types'
import { ComputerFeeds } from '../computer/feed'
import { allowed, changeDiff, listChanges, listDir, listMedia, readComputerFile, rootOf } from '../computer/files'
import { openInEditor } from '../git'
import { findTranscript } from '../sessions'
import { idSchema, parse, pathSchema } from '../validate'
import type { IpcContext } from './context'

const cursorSchema = z.string().max(80).optional()
const imageKeySchema = z.string().max(120)

/** The agent's computer: its live feed, its files and its pictures. Everything here only reads. */
export function registerComputerIpc({ manager }: Pick<IpcContext, 'manager'>): void {
  const feeds = new ComputerFeeds(findTranscript)
  const agentOf = (raw: unknown): AgentSummary => {
    const id = parse(idSchema, raw, 'ID inválido.')
    const agent = manager.list().find((a) => a.id === id)
    if (!agent) throw new Error('Esse agente não está mais no escritório.')
    return agent
  }
  const path = (raw: unknown) => parse(pathSchema, raw, 'Caminho inválido.')

  ipcMain.handle('office:computerFeed', (_e, id: unknown, cursor: unknown) => {
    const a = agentOf(id)
    return feeds.read({ id: a.id, sessionId: a.sessionId, root: rootOf(a) }, parse(cursorSchema, cursor, 'Pedido inválido.'))
  })
  ipcMain.handle('office:computerImage', (_e, id: unknown, key: unknown) => feeds.image(agentOf(id).id, parse(imageKeySchema, key, 'Imagem inválida.')))
  ipcMain.handle('office:computerDir', (_e, id: unknown, dir: unknown) => listDir(rootOf(agentOf(id)), dir === undefined ? undefined : path(dir)))
  ipcMain.handle('office:computerFile', (_e, id: unknown, file: unknown) => {
    const a = agentOf(id)
    return readComputerFile(rootOf(a), path(file), feeds.items(a.id))
  })
  ipcMain.handle('office:computerChanges', (_e, id: unknown) => listChanges(agentOf(id)))
  ipcMain.handle('office:computerDiff', (_e, id: unknown, file: unknown) => changeDiff(agentOf(id), path(file)))
  ipcMain.handle('office:computerMedia', (_e, id: unknown) => {
    const a = agentOf(id)
    return listMedia(a, feeds.items(a.id))
  })
  // The only way out to the player's own computer, and only by a click: the editor, or the folder.
  ipcMain.handle('office:computerReveal', async (_e, id: unknown, file: unknown, where: unknown): Promise<boolean> => {
    const a = agentOf(id)
    const root = rootOf(a)
    const abs = path(file)
    const real = await allowed(root, abs, feeds.items(a.id))
    if (where === 'editor') return openInEditor(root, abs)
    shell.showItemInFolder(real)
    return true
  })
}
