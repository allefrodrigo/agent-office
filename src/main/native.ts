import { AsyncLocalStorage } from 'node:async_hooks'
import { clipboard, dialog, type BrowserWindow, type MessageBoxOptions, type MessageBoxReturnValue, type OpenDialogOptions, type SaveDialogOptions } from 'electron'

/**
 * The native windows the handlers open: questions, folder and file pickers, "save as". A call from
 * the window gets the real ones. A call from a phone (mobile/) gets them on the phone: nobody may
 * be in front of the computer, and the question belongs to whoever clicked.
 */

/** Who answers in place of the computer's screen while a phone's call runs. */
export interface Asker {
  box(opts: MessageBoxOptions): Promise<MessageBoxReturnValue>
  /** A folder of the computer; null = gave up. */
  folder(opts: OpenDialogOptions): Promise<string | null>
  /** Files of the phone, copied to this computer; empty = gave up. */
  files(opts: OpenDialogOptions): Promise<string[]>
  /** Where the handler writes a file the phone downloads when the call ends. */
  save(opts: SaveDialogOptions): string
  copy(text: string): void
}

const calling = new AsyncLocalStorage<{ asker: Asker; over: boolean }>()

/** Runs a phone's call. What the call leaves running afterwards (an agent, a timer) asks on the computer, as always. */
export async function askingPhone<T>(asker: Asker, run: () => T | Promise<T>): Promise<T> {
  const call = { asker, over: false }
  try {
    return await calling.run(call, run)
  } finally {
    call.over = true
  }
}

const phone = (): Asker | null => {
  const call = calling.getStore()
  return call && !call.over ? call.asker : null
}

export function messageBox(win: BrowserWindow | null, opts: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  return phone()?.box(opts) ?? (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))
}

/** Something went wrong and the handler goes on. */
export function errorBox(title: string, detail: string): void {
  const p = phone()
  if (p) void p.box({ type: 'error', message: title, detail, buttons: ['OK'] }).catch(() => undefined)
  else dialog.showErrorBox(title, detail)
}

/** The path to write to, or null when the player gave up. */
export async function savePath(win: BrowserWindow | null, opts: SaveDialogOptions): Promise<string | null> {
  const p = phone()
  if (p) return p.save(opts)
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  return r.canceled || !r.filePath ? null : r.filePath
}

/** The folder or files picked; empty when the player gave up. */
export async function openPaths(win: BrowserWindow | null, opts: OpenDialogOptions): Promise<string[]> {
  const p = phone()
  if (p) {
    if (!opts.properties?.includes('openDirectory')) return p.files(opts)
    const folder = await p.folder(opts)
    return folder ? [folder] : []
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? [] : r.filePaths
}

export function copyText(text: string): void {
  const p = phone()
  if (p) p.copy(text)
  else clipboard.writeText(text)
}
