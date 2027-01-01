import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import type { Channels } from './server'

/** The page of a phone behind a call; null = the window of this computer. */
export const phonePage = (e: { sender: unknown }): string | null => (e.sender ? null : ((e as { page?: string }).page ?? ''))

/**
 * The phone calls the same functions as the window: this remembers each `office:*` handler as it
 * is registered, so there is one implementation, with its own checks, and not a second list.
 * Call it before the first `ipcMain.handle`.
 */
export function tapChannels(ipc: Pick<IpcMain, 'handle' | 'on'>): Channels {
  const PREFIX = 'office:'
  const calls = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const sends = new Map<string, Parameters<IpcMain['on']>[1]>()
  const handle = ipc.handle.bind(ipc)
  const on = ipc.on.bind(ipc)
  ipc.handle = (channel, listener) => {
    if (channel.startsWith(PREFIX)) calls.set(channel.slice(PREFIX.length), listener)
    return handle(channel, listener)
  }
  ipc.on = (channel, listener) => {
    if (channel.startsWith(PREFIX)) sends.set(channel.slice(PREFIX.length), listener)
    return on(channel, listener)
  }
  // No page of this computer behind the call: a handler that looks at the sender finds nobody.
  const from = (page: string) => ({ sender: null, page }) as unknown
  return {
    call: (method, args, page) => {
      const f = calls.get(method)
      if (!f) throw new Error('O computador ainda está abrindo. Tente de novo em alguns segundos.')
      return f(from(page) as IpcMainInvokeEvent, ...args)
    },
    send: (method, args, page) => void sends.get(method)?.(from(page) as IpcMainEvent, ...args),
  }
}
