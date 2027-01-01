import { mediaUrl } from '@shared/creative'
import { fileKind } from '@shared/computer'
import type { ComputerEntry, ComputerItem } from '@shared/types'
import { h, icon } from '../dom'
import { osText } from '../os-text'
import { sizeOf, shortPath, type Desk, type DeskApp } from './desk'
import { emptyState, toolButton, type Win, type Windows } from './windows'

interface Pic {
  id: string
  name: string
  kind: 'image' | 'video' | 'audio'
  t: number
  /** On disk; missing = only inside the transcript (a screenshot the agent looked at). */
  path?: string
  size?: number
  src: string | (() => Promise<string | null>)
}

interface Group {
  title: string
  pics: Pic[]
}

/** Address of a media file; the time of the last write makes a redrawn picture load again. */
export const mediaSrc = (e: Pick<ComputerEntry, 'path' | 'modified'>): string => `${mediaUrl(e.path)}?v=${Math.round(e.modified ?? 0)}`

/** The agent's pictures: what it made, what it looked at, what you sent. */
export class ImagesApp implements DeskApp {
  readonly win: Win
  private grid = h('div', { class: 'pc-scroll pc-gallery' })
  private stage = h('div', { class: 'pc-stage', hidden: true })
  private media: ComputerEntry[] = []
  private open_: string | null = null
  private shown = ''
  private drawn = ''

  constructor(
    private desk: Desk,
    windows: Windows,
  ) {
    this.win = windows.add('images', 'Imagens', { x: 0.2, y: 0.08, w: 0.58, h: 0.74 })
    this.win.body.append(this.grid, this.stage)
    this.stage.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') this.step(e.key === 'ArrowRight' ? 1 : -1)
    })
    this.draw()
  }

  reset(): void {
    this.media = []
    this.back()
    this.draw()
  }

  update(items: ComputerItem[]): void {
    if (items.some((i) => i.images?.length)) this.draw()
  }

  /** The file is in the list as it is now (a redrawn picture is new again). */
  has(e: ComputerEntry | undefined): boolean {
    return !!e && this.media.some((m) => m.path === e.path && m.modified === e.modified)
  }

  setMedia(list: ComputerEntry[]): void {
    this.media = list
    this.draw()
  }

  show(item: ComputerItem, live: boolean): HTMLElement | null {
    const path = item.kind === 'write' || item.kind === 'read' ? item.path : undefined
    const pic = this.pics().find((p) => (path && p.path === path) || item.images?.some((i) => i.key === p.id))
    if (live && pic) this.view(pic.id)
    return this.stage.hidden ? this.grid : this.stage
  }

  /** Shows a file of the disk, in the list or not. */
  async open(path: string): Promise<void> {
    this.win.open()
    if (!this.media.some((m) => m.path === path)) {
      const f = await window.office.computerFile(this.desk.agentId, path)
      this.media = [{ name: f.name, path: f.path, dir: false, size: f.size, modified: f.modified }, ...this.media]
      path = f.path
      this.draw()
    }
    this.view(path)
    this.stage.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }

  /** Esc: from the picture back to the gallery. False when there was none open. */
  back(): boolean {
    if (this.stage.hidden) return false
    this.open_ = null
    this.shown = ''
    this.stage.hidden = true
    this.stage.replaceChildren()
    this.grid.hidden = false
    this.win.setTitle('Imagens')
    return true
  }

  private groups(): Group[] {
    const items = this.desk.feed.list()
    const start = items[0]?.t ?? 0
    const file = (m: ComputerEntry): Pic => ({ id: m.path, name: m.name, kind: fileKind(m.path) as Pic['kind'], t: m.modified ?? 0, path: m.path, size: m.size, src: mediaSrc(m) })
    const onDisk = new Set(this.media.map((m) => m.path))
    const inline = (mine: boolean): Pic[] =>
      items
        // an image read from the disk already shows as its file
        .filter((i) => i.images && (i.kind === 'say' && !!i.mine) === mine && !(i.kind === 'read' && onDisk.has(i.path)))
        .flatMap((i) => i.images!.map((img, k): Pic => ({ id: img.key, name: mine ? 'Você mandou' : i.kind === 'read' ? shortPath(this.desk.feed.root, i.path) : `Captura ${k + 1}`, kind: 'image', t: i.t, src: () => this.desk.feed.image(img.key) })))
        .reverse()
    return [
      { title: 'Feitas nesta sessão', pics: this.media.filter((m) => (m.modified ?? 0) >= start).map(file) },
      { title: 'Vistas pelo agente', pics: inline(false) },
      { title: 'Que você mandou', pics: inline(true) },
      { title: 'Da pasta do projeto', pics: this.media.filter((m) => (m.modified ?? 0) < start).map(file) },
    ].filter((g) => g.pics.length)
  }

  private pics(): Pic[] {
    return this.groups().flatMap((g) => g.pics)
  }

  private draw(): void {
    const groups = this.groups()
    const key = groups.map((g) => g.title + g.pics.map((p) => p.id + p.t).join()).join('|')
    if (key === this.drawn && this.grid.childElementCount) return
    this.drawn = key
    if (!groups.length) {
      this.grid.replaceChildren(emptyState('Nenhuma imagem ainda', 'Capturas, imagens e vídeos que o agente fizer ou abrir aparecem aqui.'))
      return
    }
    this.grid.replaceChildren(
      ...groups.map((g) => h('section', {}, h('h3', {}, g.title), h('div', { class: 'pc-grid' }, g.pics.map((p) => h('button', { type: 'button', class: 'pc-pic', title: p.path ?? p.name, onclick: () => this.view(p.id) }, h('span', { class: 'pc-thumb' }, this.media_(p, true)), h('span', { class: 'pc-pic-name' }, p.name)))))),
    )
  }

  private media_(p: Pic, small: boolean): HTMLElement {
    if (p.kind === 'audio') return small ? h('span', { class: 'pc-thumb-icon' }, icon('volume', 26)) : h('audio', { src: p.src as string, controls: true })
    if (p.kind === 'video') return h('video', { src: p.src as string, preload: 'metadata', muted: small, controls: !small, playsinline: true })
    const img = h('img', { alt: p.name, loading: small ? 'lazy' : undefined, draggable: 'false' })
    img.addEventListener('error', () => img.replaceWith(h('span', { class: 'pc-thumb-icon', title: 'A imagem não abriu' }, icon('image', 26))))
    if (typeof p.src === 'string') img.src = p.src
    else void p.src().then((url) => (url ? (img.src = url) : img.dispatchEvent(new Event('error'))))
    return img
  }

  private view(id: string): void {
    const pics = this.pics()
    const i = pics.findIndex((p) => p.id === id)
    if (i < 0) return
    const p = pics[i]
    // already on screen, unless it was drawn again since
    const key = `${id}@${p.t}`
    if (this.shown === key) return
    this.shown = key
    this.open_ = id
    this.grid.hidden = true
    this.stage.hidden = false
    this.win.setTitle(p.name)
    const nav = (step: number, name: string, label: string) => {
      const b = toolButton(name, label, () => this.step(step))
      b.disabled = !pics[i + step]
      if (step < 0) b.classList.add('pc-flip')
      return b
    }
    this.stage.replaceChildren(
      h(
        'div',
        { class: 'pc-bar' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => this.back() }, icon('undo', 13), 'Todas'),
        h('span', { class: 'pc-stage-name', title: p.path ?? p.name }, p.path ? shortPath(this.desk.feed.root, p.path) : p.name, p.size ? h('small', {}, sizeOf(p.size)) : null),
        nav(-1, 'chevron', 'Anterior (←)'),
        nav(1, 'chevron', 'Próxima (→)'),
        p.path ? toolButton('copy', 'Copiar o caminho', () => this.desk.copy(p.path!, 'Caminho copiado.')) : null,
        p.path ? toolButton('folder', osText(this.desk.platform).revealTitle, () => this.desk.reveal(p.path!, 'folder')) : null,
      ),
      h('div', { class: 'pc-canvas' }, this.media_(p, false)),
    )
  }

  private step(by: number): void {
    const pics = this.pics()
    const next = pics[pics.findIndex((p) => p.id === this.open_) + by]
    if (!next) return
    this.view(next.id)
    this.stage.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }
}
