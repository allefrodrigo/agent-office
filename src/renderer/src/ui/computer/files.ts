import { fileKind, touchedFiles } from '@shared/computer'
import type { ComputerEntry, ComputerItem } from '@shared/types'
import { h, icon, timeAgo } from '../dom'
import { appIcon, fileIcon } from './art'
import { errorText, shortPath, sizeOf, type Desk, type DeskApp } from './desk'
import { mediaSrc } from './images'
import { emptyState, type Win, type Windows } from './windows'

const STATUS = { added: 'novo', modified: 'alterado', deleted: 'apagado' } as const

/** null = "Mexidos pelo agente"; else a folder. */
type Where = string | null

/** The agent's files: what it touched this session, and its whole project folder. Nothing opens outside this computer. */
export class FilesApp implements DeskApp {
  readonly win: Win
  private side = h('nav', { class: 'pc-side', 'aria-label': 'Lugares' })
  private crumbs = h('div', { class: 'pc-crumbs' })
  private list = h('div', { class: 'pc-scroll pc-files' })
  private at: Where = null
  private turn = 0

  constructor(
    private desk: Desk,
    windows: Windows,
  ) {
    this.win = windows.add('files', 'Arquivos', { x: 0.06, y: 0.1, w: 0.56, h: 0.68 })
    this.win.body.append(this.side, h('div', { class: 'pc-main' }, h('div', { class: 'pc-bar' }, this.crumbs), this.list))
  }

  reset(): void {
    this.at = null
    if (this.win.visible) void this.draw()
  }

  update(items: ComputerItem[]): void {
    if (this.win.visible && this.at === null && items.some((i) => i.kind === 'write' || i.kind === 'read')) void this.draw()
  }

  show(): null {
    return null
  }

  /** The changes in the folder were read again. */
  refresh(): void {
    if (this.win.visible) void this.draw()
  }

  open(at?: Where): void {
    if (at !== undefined) this.at = at
    this.win.open()
    void this.draw()
  }

  private go(at: Where): void {
    this.at = at
    this.list.scrollTop = 0
    void this.draw()
  }

  private async draw(): Promise<void> {
    const root = this.desk.feed.root
    const turn = ++this.turn
    const place = (at: Where, name: string, label: string) =>
      h('button', { type: 'button', class: 'pc-side-row' + ((at === null) === (this.at === null) ? ' on' : ''), onclick: () => this.go(at) }, icon(name, 13), h('span', { class: 'pc-side-text' }, h('span', {}, label)))
    this.side.replaceChildren(place(null, 'edit', 'Mexidos pelo agente'), place(root, 'folder', 'Pasta do projeto'))
    if (this.at === null) {
      this.crumbs.replaceChildren(h('strong', {}, 'Mexidos pelo agente'))
      this.fill(this.touched(), true)
      return
    }
    // "loja / src / ui": each step goes back to its folder
    const parts = shortPath(root, this.at) === this.at ? [] : shortPath(root, this.at).split(/[\\/]/)
    const steps = [root.split(/[\\/]/).filter(Boolean).pop() ?? root, ...parts]
    this.crumbs.replaceChildren(
      ...steps.flatMap((name, i) => {
        const path = i ? `${root}/${parts.slice(0, i).join('/')}` : root
        return [i ? h('span', { class: 'pc-sep', 'aria-hidden': 'true' }, icon('chevron', 11)) : null, i === steps.length - 1 ? h('strong', {}, name) : h('button', { type: 'button', onclick: () => this.go(path) }, name)].filter((x) => x !== null)
      }),
    )
    try {
      const entries = await window.office.computerDir(this.desk.agentId, this.at === root ? undefined : this.at)
      if (turn !== this.turn) return
      const status = new Map(this.desk.changes().map((c) => [c.path, c.status]))
      this.fill(
        entries.map((e) => ({ ...e, status: status.get(e.path) })),
        false,
      )
    } catch (err) {
      if (turn === this.turn) this.list.replaceChildren(emptyState('Não abriu a pasta', errorText(err)))
    }
  }

  /** What changed in the folder plus what the session wrote or read, newest first. */
  private touched(): ComputerEntry[] {
    const changes = this.desk.changes()
    const known = new Set(changes.map((c) => c.path))
    const read = touchedFiles(this.desk.feed.list())
      .filter((f) => !known.has(f.path))
      .map((f): ComputerEntry => ({ name: f.path.split(/[\\/]/).pop() ?? f.path, path: f.path, dir: false, modified: f.t, status: undefined }))
    return [...changes, ...read.slice(0, 200)]
  }

  private fill(entries: ComputerEntry[], flat: boolean): void {
    if (!entries.length) {
      this.list.replaceChildren(flat ? emptyState('Nenhum arquivo mexido', 'Os arquivos que o agente ler, criar ou alterar aparecem aqui.') : emptyState('Pasta vazia', 'Não há nada nesta pasta.'))
      return
    }
    const changed = this.desk.changes()
    this.list.replaceChildren(...entries.map((e) => this.row(e, flat, e.dir && changed.some((c) => c.path.startsWith(e.path + '/') || c.path.startsWith(e.path + '\\')))))
  }

  private row(e: ComputerEntry, flat: boolean, holds: boolean): HTMLElement {
    const gone = e.status === 'deleted'
    const rel = shortPath(this.desk.feed.root, e.path)
    const folder = flat ? rel.slice(0, Math.max(0, rel.length - e.name.length - 1)) : ''
    return h(
      'button',
      { type: 'button', class: 'pc-file' + (gone ? ' gone' : ''), title: e.path, disabled: gone, onclick: () => (e.dir ? this.go(e.path) : this.desk.openFile(e.path)) },
      e.dir ? appIcon('folder', 24) : thumb(e, 24),
      h('span', { class: 'pc-file-name' }, h('span', {}, e.name), folder ? h('small', {}, folder) : null),
      e.status ? h('span', { class: `pc-st pc-st-${e.status}` }, STATUS[e.status]) : holds ? h('span', { class: 'pc-st pc-st-modified' }, 'com mudanças') : flat ? h('span', { class: 'pc-st' }, 'lido') : null,
      h('span', { class: 'pc-file-when' }, e.modified ? timeAgo(e.modified) : ''),
      h('span', { class: 'pc-file-size' }, e.dir ? '' : sizeOf(e.size)),
    )
  }
}

/** A small picture of the file: itself for images, a sheet of paper for the rest. */
export function thumb(e: ComputerEntry, size: number): HTMLElement {
  if (fileKind(e.path) !== 'image' || e.status === 'deleted') return fileKind(e.path) === 'video' ? appIcon('images', size) : fileIcon(e.name, size)
  const img = h('img', { class: 'pc-mini', src: mediaSrc(e), alt: '', loading: 'lazy', draggable: 'false', style: `width:${size}px;height:${size}px` })
  img.addEventListener('error', () => img.replaceWith(fileIcon(e.name, size)))
  return img
}
