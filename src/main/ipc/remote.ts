import { ipcMain } from 'electron'
import { z } from 'zod'
import { REMOTE_LIMITS } from '@shared/remote'
import { phonePage } from '../mobile/tap'
import type { RemoteDesk } from '../remote'
import { nameSchema } from '../remote/schema'
import { parse } from '../validate'

/** Configurações → Computadores: pairing, what each computer sees, and the pause. */
export function registerRemoteIpc(desk: RemoteDesk): void {
  const floorsSchema = z.array(z.string().min(1).max(REMOTE_LIMITS.id)).max(200)
  const peerId = (raw: unknown) => parse(z.string().regex(/^[a-f0-9]{16}$/), raw, 'Esse computador não está mais pareado.')
  const standingSchema = z.object({ floor: z.string().min(1).max(400), x: z.number().min(0).max(100), z: z.number().min(0).max(100), angle: z.number().min(-7).max(7) })
  const patchSchema = z.strictObject({ level: z.enum(['off', 'view', 'talk', 'command']).optional(), floors: floorsSchema.optional(), watch: z.boolean().optional() })

  ipcMain.handle('office:remoteState', () => desk.refresh())
  ipcMain.handle('office:remoteDevices', () => desk.devices())
  ipcMain.handle('office:remoteOffer', () => desk.offer())
  ipcMain.handle('office:remoteCancelOffer', () => desk.cancelOffer())
  ipcMain.handle('office:remoteAccept', (_e, floors: unknown, watch: unknown) => desk.accept(parse(floorsSchema, floors, 'Escolha os andares que ele pode ver.'), watch === true))
  ipcMain.handle('office:remotePair', (_e, address: unknown, code: unknown, share: unknown) =>
    desk.pair(
      parse(z.string().min(1).max(255), address, 'Escolha um computador da lista.'),
      parse(z.string().max(40), code, 'O código tem 12 letras e números.'),
      parse(floorsSchema, share, 'Escolha os andares que ele pode ver.'),
    ),
  )
  ipcMain.handle('office:remoteUpdatePeer', (_e, id: unknown, patch: unknown) => desk.update(peerId(id), parse(patchSchema, patch, 'Não consegui salvar esse ajuste.')))
  ipcMain.handle('office:remoteForget', (_e, id: unknown) => desk.forget(peerId(id)))
  ipcMain.handle('office:remotePause', (_e, on: unknown) => desk.pause(on === true))
  ipcMain.handle('office:remoteRename', (_e, name: unknown) => desk.rename(parse(nameSchema, name, 'Dê um nome a este computador.')))
  ipcMain.handle('office:remoteRetry', () => desk.wake(true))
  // The page's files may be paths of this disk; desk.call reads them, so only their content leaves.
  ipcMain.handle('office:farCall', (_e, method: unknown, args: unknown) => desk.call(method, args))
  ipcMain.on('office:farWatch', (e, id: unknown) => desk.follow(z.string().max(400).nullable().catch(null).parse(id), phonePage(e) ?? ''))
  ipcMain.on('office:presence', (_e, at: unknown) => {
    const p = standingSchema.nullable().safeParse(at)
    if (p.success) desk.stand(p.data)
  })
}
