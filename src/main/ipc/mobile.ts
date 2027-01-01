import { ipcMain } from 'electron'
import { z } from 'zod'
import type { MobileDesk } from '../mobile'
import { parse } from '../validate'

/** Configurações → Celular. All but the state are refused to a phone (MOBILE_RULES). */
export function registerMobileIpc(desk: MobileDesk): void {
  ipcMain.handle('office:mobileState', () => desk.state())
  ipcMain.handle('office:mobileEnable', (_e, on: unknown) => desk.enable(on === true))
  ipcMain.handle('office:mobileOffer', () => desk.offer())
  ipcMain.handle('office:mobileCancelOffer', () => desk.cancelOffer())
  ipcMain.handle('office:mobileForget', (_e, id: unknown) => desk.forget(parse(z.string().regex(/^[a-f0-9]{16}$/), id, 'Esse celular já foi esquecido.')))
}
