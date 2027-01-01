import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { app, type MessageBoxOptions, type MessageBoxReturnValue, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import type { MobileAsk, ToPhone } from '@shared/mobile'
import { MEDIA_EXT } from '@shared/creative'
import type { Asker } from '../native'
import { firstFolder } from './folders'

/**
 * One phone on the line: the questions and pickers the handlers open show on it, and the files that
 * come and go. A dropped line answers "cancel" to everything open.
 */

export interface GuestDeps {
  say(m: ToPhone): void
  /** The floors' folders: shortcuts of the folder picker. */
  floors(): { name: string; cwd: string }[]
}

/** What one call of the phone may open; `done` ends it. */
export interface Errand extends Asker {
  /** Sends the files the call wrote, and hides this computer's path in what it answers. */
  done(result: unknown, failed?: boolean): unknown
}

interface Pending {
  ask: MobileAsk
  /** null = the phone gave up, or left. */
  settle(v: unknown): void
  /** Files that already arrived. */
  files: string[]
  folder: string
}

/** A name that came from the phone, good for a file of this disk. */
export function safeName(raw: string): string {
  const name = raw
    .split(/[\\/]/)
    .at(-1)!
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const ext = extname(name).slice(0, 12)
  const stem = name.slice(0, name.length - ext.length).slice(0, 80)
  // Windows gives these names to devices.
  return (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? `_${stem}` : stem || 'arquivo') + ext
}

export class Guest {
  private asks = new Map<string, Pending>()
  private gifts = new Map<string, { path: string; name: string }>()
  private temp: string | null = null
  private closed = false

  constructor(private d: GuestDeps) {}

  private tempDir(): string {
    return (this.temp ??= mkdtempSync(join(tmpdir(), 'agent-office-celular-')))
  }

  private ask(ask: MobileAsk, folder = '', over?: AbortSignal): Promise<{ v: unknown; files: string[] }> {
    if (this.closed || over?.aborted) return Promise.resolve({ v: null, files: [] })
    const id = randomUUID()
    return new Promise((resolve) => {
      const p: Pending = {
        ask,
        folder,
        files: [],
        settle: (v) => {
          this.asks.delete(id)
          resolve({ v, files: p.files })
        },
      }
      this.asks.set(id, p)
      this.d.say({ t: 'ask', id, ask })
      over?.addEventListener('abort', () => {
        if (!this.asks.has(id)) return
        p.settle(null)
        this.d.say({ t: 'over', id })
      })
    })
  }

  answer(id: string, v: unknown): void {
    this.asks.get(id)?.settle(v)
  }

  walking(id: string): boolean {
    return this.asks.get(id)?.ask.kind === 'folder'
  }

  wantsFiles(id: string): boolean {
    return this.asks.get(id)?.ask.kind === 'files'
  }

  /** Where an arriving file goes; null = not one the picker takes. */
  receive(id: string, rawName: string): string | null {
    const p = this.asks.get(id)
    if (p?.ask.kind !== 'files' || p.files.length >= (p.ask.multi ? 50 : 1)) return null
    const name = safeName(rawName)
    const ext = extname(name).slice(1).toLowerCase()
    if (!p.ask.extensions.includes(ext)) return null
    mkdirSync(p.folder, { recursive: true })
    let path = join(p.folder, name)
    for (let i = 2; existsSync(path); i++) path = join(p.folder, `${name.slice(0, -ext.length - 1)} ${i}.${ext}`)
    return path
  }

  received(id: string, path: string): void {
    const p = this.asks.get(id)
    if (p) p.files.push(path)
    else rmSync(path, { force: true })
  }

  /** A file made for this phone, once. */
  take(token: string): { path: string; name: string } | undefined {
    const g = this.gifts.get(token)
    this.gifts.delete(token)
    return g
  }

  errand(): Errand {
    const made: { path: string; name: string }[] = []
    const passing: string[] = []
    return {
      box: async (o: MessageBoxOptions): Promise<MessageBoxReturnValue> => {
        const buttons = o.buttons?.length ? o.buttons : ['OK']
        const cancel = o.cancelId ?? buttons.length - 1
        const box: MobileAsk = {
          kind: 'box',
          message: o.message,
          detail: o.detail,
          buttons,
          defaultId: o.defaultId,
          cancelId: cancel,
          danger: o.type === 'warning' || o.type === 'error',
          checkboxLabel: o.checkboxLabel,
          checkboxChecked: o.checkboxChecked,
        }
        const { v } = await this.ask(box, '', o.signal)
        const r = (v ?? {}) as { response?: unknown; checked?: unknown }
        // Anything but one of the buttons is "cancel".
        const response = typeof r.response === 'number' && Number.isInteger(r.response) && r.response >= 0 && r.response < buttons.length ? r.response : cancel
        return { response, checkboxChecked: r.checked === true }
      },
      folder: async (o: OpenDialogOptions) => {
        const { v } = await this.ask({ kind: 'folder', title: o.title ?? 'Escolha uma pasta', at: await firstFolder(o.defaultPath, this.d.floors()) })
        return typeof v === 'string' && v ? v : null
      },
      files: async (o: OpenDialogOptions) => {
        const extensions = (o.filters ?? []).flatMap((f) => f.extensions.map((e) => e.toLowerCase()))
        // The studio keeps pointing at its media; a spreadsheet or an export is read once.
        const media = extensions.every((e) => MEDIA_EXT.test(`.${e}`))
        const folder = media ? join(app.getPath('documents'), 'Agent Office', 'Do celular') : join(this.tempDir(), randomBytes(6).toString('hex'))
        const { v, files } = await this.ask({ kind: 'files', title: o.title ?? 'Escolha um arquivo', extensions, multi: !!o.properties?.includes('multiSelections') }, folder)
        if (!media) passing.push(folder)
        if (v === true) return files
        for (const f of files) rmSync(f, { force: true })
        return []
      },
      save: (o: SaveDialogOptions) => {
        const name = safeName(basename(o.defaultPath ?? 'arquivo'))
        const path = join(this.tempDir(), `${randomBytes(6).toString('hex')}-${name}`)
        made.push({ path, name })
        return path
      },
      copy: (text: string) => void this.ask({ kind: 'copy', text }),
      done: (result: unknown, failed = false) => {
        for (const dir of passing) rmSync(dir, { recursive: true, force: true })
        let out = result
        for (const f of made) {
          if (out === f.path) out = f.name
          if (failed || this.closed || !existsSync(f.path)) {
            rmSync(f.path, { force: true })
            continue
          }
          const token = randomBytes(24).toString('base64url')
          this.gifts.set(token, f)
          this.d.say({ t: 'get', token, name: f.name })
        }
        if (this.closed) this.clean()
        return out
      },
    }
  }

  private clean(): void {
    if (this.temp) rmSync(this.temp, { recursive: true, force: true })
    this.temp = null
  }

  close(): void {
    this.closed = true
    for (const p of [...this.asks.values()]) p.settle(null)
    this.gifts.clear()
    this.clean()
  }
}
