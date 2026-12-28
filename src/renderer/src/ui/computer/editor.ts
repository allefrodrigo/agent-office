import { baseName, fileKind, frontMatterAsCode, isSecretPath } from '@shared/computer'
import type { ComputerFile, ComputerHunk, ComputerItem } from '@shared/types'
import { h, icon } from '../dom'
import { renderMarkdown } from '../markdown'
import { osText } from '../os-text'
import { errorText, shortPath, sizeOf, type Desk, type DeskApp } from './desk'
import { highlight, type Token } from './highlight'
import { emptyState, segmented, toolButton, type Win, type Windows } from './windows'

type Mode = 'read' | 'code' | 'diff'

interface Tab {
  path: string
  file?: ComputerFile
  error?: string
  mode: Mode
  /** A file of keys or passwords the player asked to see. */
  shown?: boolean
  /** Changed lines of the last edit (1-based), and whether they still have to be typed on screen. */
  marks: Set<number>
  type?: boolean
  top: number
  diff?: string
}

const LINE = 19
/** Lines drawn together; the others are blank space of the right height until they scroll in. */
const BLOCK = 60
const MAX_TABS = 10
/** Lines that get typed one after the other; the rest of a big edit shows at once. */
const TYPED = 14

/** The agent's editor: the files it wrote or read, each in a tab, following its edits line by line. */
export class EditorApp implements DeskApp {
  readonly win: Win
  private tabs: Tab[] = []
  private active: Tab | null = null
  private tabBar = h('div', { class: 'pc-tabs', role: 'tablist', 'aria-label': 'Arquivos abertos' })
  private view = h('div', { class: 'pc-editor-view' })
  private status = h('footer', { class: 'pc-status' })
  private modes = segmented<Mode>(
    'Como ver o arquivo',
    [
      ['read', 'Leitura'],
      ['code', 'Código'],
      ['diff', 'Mudanças'],
    ],
    (m) => this.setMode(m),
  )
  private scroller: HTMLElement | null = null
  private seen: IntersectionObserver | null = null
  /** The last redraw asked; an older answer that arrives late is dropped. */
  private turn = 0

  constructor(
    private desk: Desk,
    windows: Windows,
  ) {
    this.win = windows.add('editor', 'Editor', { x: 0.02, y: 0.03, w: 0.56, h: 0.8 })
    this.win.tools.append(
      this.modes.el,
      toolButton('copy', 'Copiar o caminho', () => this.active && desk.copy(this.active.path, 'Caminho copiado.')),
      toolButton('external', 'Abrir no meu editor (Cursor ou VS Code)', () => this.active && desk.reveal(this.active.path, 'editor')),
    )
    this.win.body.append(this.tabBar, this.view, this.status)
    this.draw()
  }

  reset(): void {
    this.tabs = []
    this.active = null
    this.draw()
  }

  /** Some file is open. */
  get busy(): boolean {
    return this.tabs.length > 0
  }

  update(items: ComputerItem[]): void {
    // a command may have written the file on screen (sed, a formatter, git)
    if (this.active && this.win.visible && items.some((i) => i.done && (i.kind === 'command' || (i.kind === 'write' && i.path === this.active!.path)))) void this.reload(this.active)
  }

  /** History, when the screen opens: tabs for these files, the first one in front. */
  restore(paths: string[]): void {
    for (const p of paths.slice(0, 5).reverse()) this.tab(p)
    this.active = this.tabs.at(-1) ?? null
    this.draw()
    if (this.active) void this.reload(this.active)
  }

  show(item: ComputerItem, live: boolean): HTMLElement | null {
    if (item.kind !== 'write' && item.kind !== 'read') return null
    if (live) {
      const t = this.tab(item.path)
      if (item.kind === 'write') t.mode = 'code'
      this.activate(t)
      void this.reload(t, item.kind === 'write' && item.done && !item.isError ? item.hunks : undefined).then(() => {
        if (item.kind === 'read' && item.line && this.active === t) this.scrollTo(item.line)
      })
    }
    return this.active?.path === item.path ? this.pointAt(this.active) : null
  }

  async open(path: string): Promise<void> {
    const t = this.tab(path)
    this.activate(t)
    this.win.open()
    await this.reload(t)
  }

  private tab(path: string): Tab {
    let t = this.tabs.find((x) => x.path === path)
    if (t) return t
    t = { path, mode: readable(path) ? 'read' : 'code', marks: new Set(), top: 0 }
    this.tabs.push(t)
    if (this.tabs.length > MAX_TABS) this.tabs.splice(
      this.tabs.findIndex((x) => x !== this.active && x !== t),
      1,
    )
    return t
  }

  private activate(t: Tab): void {
    if (this.active === t) return
    if (this.active && this.scroller) this.active.top = this.scroller.scrollTop
    this.active = t
    this.draw()
  }

  private closeTab(t: Tab): void {
    const i = this.tabs.indexOf(t)
    this.tabs.splice(i, 1)
    if (this.active === t) {
      this.active = this.tabs[Math.min(i, this.tabs.length - 1)] ?? null
      if (this.active) void this.reload(this.active)
    }
    this.draw()
  }

  private setMode(m: Mode): void {
    const t = this.active
    if (!t || t.mode === m) return
    t.mode = m
    t.top = 0
    this.draw()
    if (m === 'diff') void this.loadDiff(t)
  }

  /** Reads the file again; draws only when something changed. `hunks`: the edit that just happened. */
  private async reload(t: Tab, hunks?: ComputerHunk[]): Promise<void> {
    const before = t.file
    try {
      const file = await window.office.computerFile(this.desk.agentId, t.path)
      const same = before?.text === file.text && before?.kind === file.kind && !t.error
      t.file = file
      t.error = undefined
      if (hunks || !same) {
        const marks = hunks?.length ? marksOf(hunks, file.text ?? '') : before?.text !== undefined && file.text !== undefined ? changedLines(before.text, file.text) : new Set<number>()
        t.marks = marks
        t.type = marks.size > 0
        t.diff = undefined
      } else if (before) return
    } catch (err) {
      // a new file still waiting for your yes, or one already deleted
      t.error = errorText(err)
      t.file = undefined
    }
    if (this.active !== t) return
    if (this.scroller) t.top = this.scroller.scrollTop
    this.draw()
    if (t.mode === 'diff') void this.loadDiff(t)
    else if (t.marks.size && t.type) this.scrollTo(Math.min(...t.marks))
    t.type = false
  }

  private async loadDiff(t: Tab): Promise<void> {
    const turn = ++this.turn
    const text = await window.office.computerDiff(this.desk.agentId, t.path).catch((err) => `!${errorText(err)}`)
    if (turn !== this.turn || this.active !== t || t.mode !== 'diff') return
    t.diff = text
    this.draw()
  }

  private pointAt(t: Tab): HTMLElement {
    const first = t.marks.size ? Math.min(...t.marks) : 0
    return (first ? this.view.querySelector<HTMLElement>(`[data-n="${first}"]`) : null) ?? this.scroller ?? this.view
  }

  private scrollTo(line: number): void {
    if (!this.scroller) return
    this.scroller.scrollTop = Math.max(0, (line - 1) * LINE - this.scroller.clientHeight / 3)
    // the block under the new position is drawn now, so the mouse has a line to go to
    for (const b of this.scroller.querySelectorAll<HTMLElement>('.pc-block')) {
      const from = Number(b.dataset.from)
      if (line > from && line <= from + BLOCK) (b as HTMLElement & { fill?: () => void }).fill?.()
    }
  }

  // ---------- drawing ----------

  private draw(): void {
    this.seen?.disconnect()
    this.seen = null
    this.scroller = null
    const t = this.active
    this.win.setTitle(t ? baseName(t.path) : 'Editor')
    this.tabBar.replaceChildren(...this.tabs.map((x) => this.tabView(x)))
    this.tabBar.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const text = t?.file?.text !== undefined && (!isSecretPath(t.path) || !!t.shown)
    this.modes.el.hidden = !text
    if (t) this.modes.set(t.mode, readable(t.path) ? undefined : ['code', 'diff'])
    this.status.replaceChildren(...(t ? this.statusView(t) : []))
    this.view.replaceChildren(t ? this.content(t) : emptyState('Nenhum arquivo aberto', 'Os arquivos que o agente ler ou editar abrem aqui. Você também pode abrir um pela janela Arquivos.'))
    if (this.scroller && t) (this.scroller as HTMLElement).scrollTop = t.top
  }

  private tabView(t: Tab): HTMLElement {
    const name = baseName(t.path)
    return h(
      'div',
      { class: 'pc-tab' + (t === this.active ? ' on' : '') },
      h('button', { type: 'button', class: 'pc-tab-name', role: 'tab', 'aria-selected': String(t === this.active), title: t.path, onclick: () => (this.activate(t), void this.reload(t)) }, name),
      h('button', { type: 'button', class: 'pc-tab-x', title: `Fechar ${name}`, 'aria-label': `Fechar ${name}`, onclick: () => this.closeTab(t) }, icon('x', 11)),
    )
  }

  private statusView(t: Tab): HTMLElement[] {
    const change = this.desk.changes().find((c) => c.path === t.path)
    const out = [h('span', { class: 'pc-status-path', title: t.path }, shortPath(this.desk.feed.root, t.path))]
    if (change?.status) out.push(h('span', { class: `pc-st pc-st-${change.status}` }, change.status === 'added' ? 'arquivo novo' : change.status === 'deleted' ? 'apagado' : 'alterado'))
    if (t.file?.text !== undefined) out.push(h('span', {}, `${t.file.text.split('\n').length.toLocaleString('pt-BR')} linhas`))
    if (t.file) out.push(h('span', {}, sizeOf(t.file.size)))
    return out
  }

  private content(t: Tab): HTMLElement {
    if (t.error) return emptyState('Não dá para abrir', t.error)
    const f = t.file
    if (!f) return h('div', { class: 'pc-loading' }, 'Abrindo…')
    if (isSecretPath(t.path) && !t.shown) {
      return h(
        'div',
        { class: 'pc-empty' },
        h('strong', {}, 'Arquivo com senhas ou chaves'),
        h('p', {}, 'Escondido para não aparecer sem querer, por exemplo numa chamada com a tela compartilhada.'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => ((t.shown = true), this.draw()) }, icon('eye', 13), 'Mostrar mesmo assim'),
      )
    }
    if (f.text === undefined) {
      return h(
        'div',
        { class: 'pc-empty' },
        h('strong', {}, 'Esse formato não abre aqui'),
        h('p', {}, `${f.name}, ${sizeOf(f.size)}.`),
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => this.desk.reveal(t.path, 'folder') }, icon('folder', 13), osText(this.desk.platform).revealTitle),
      )
    }
    if (t.mode === 'diff') return this.diffView(t)
    // drawn as a picture: scripts inside an SVG do not run in an <img>
    if (t.mode === 'read' && isSvg(t.path)) return h('div', { class: 'pc-canvas' }, h('img', { src: `data:image/svg+xml,${encodeURIComponent(f.text)}`, alt: f.name }))
    if (t.mode === 'read' && f.kind === 'markdown') return (this.scroller = h('div', { class: 'pc-scroll pc-read', tabindex: 0 }, renderMarkdown(frontMatterAsCode(f.text))))
    return this.codeView(t, f)
  }

  private diffView(t: Tab): HTMLElement {
    if (t.diff === undefined) return h('div', { class: 'pc-loading' }, 'Comparando…')
    if (t.diff.startsWith('!')) return emptyState('Sem comparação', t.diff.slice(1))
    if (!t.diff.trim()) return emptyState('Nada mudou aqui', 'O arquivo está igual ao ponto de partida do agente.')
    const lines = t.diff.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |\\ No newline)/.test(l))
    const pre = h('div', { class: 'pc-code' })
    for (const l of lines) {
      const kind = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx'
      pre.append(h('div', { class: `pc-d pc-d-${kind}` }, kind === 'hunk' ? l.replace(/^@@ -(\d+)[^+]*\+(\d+)[^@]*@@ ?/, (_m, _a, b) => `linha ${b}  `) : l || ' '))
    }
    return (this.scroller = h('div', { class: 'pc-scroll', tabindex: 0 }, pre))
  }

  private codeView(t: Tab, f: ComputerFile): HTMLElement {
    const lines = highlight(f.text!, f.name)
    // the empty piece after the last line break is not a line
    if (lines.length > 1 && !lines.at(-1)!.length) lines.pop()
    const digits = String(lines.length).length
    const code = h('div', { class: 'pc-code', style: `--digits:${digits}` })
    const scroller = h('div', { class: 'pc-scroll', tabindex: 0, 'aria-label': `Conteúdo de ${f.name}` }, code)
    const typed = t.type ? [...t.marks].sort((a, b) => a - b).slice(0, TYPED) : []
    const fills = new Map<Element, () => void>()
    this.seen = new IntersectionObserver((list) => list.forEach((e) => e.isIntersecting && fills.get(e.target)?.()), { root: scroller, rootMargin: '600px 0px' })
    for (let from = 0; from < lines.length; from += BLOCK) {
      const part = lines.slice(from, from + BLOCK)
      const block = h('div', { class: 'pc-block', 'data-from': from, style: `min-height:${part.length * LINE}px` })
      let filled = false
      const fill = () => {
        if (filled) return
        filled = true
        block.append(...part.map((tokens, i) => lineView(tokens, from + i + 1, t.marks.has(from + i + 1), typed.indexOf(from + i + 1))))
      }
      fills.set(block, fill)
      Object.assign(block, { fill })
      if (from < BLOCK * 2) fill()
      this.seen.observe(block)
      code.append(block)
    }
    if (f.cut) code.append(h('div', { class: 'pc-cut' }, 'O arquivo continua, mas é grande demais para mostrar inteiro aqui.'))
    this.scroller = scroller
    return scroller
  }
}

const isSvg = (path: string): boolean => /\.svg$/i.test(path)
/** Files that also open drawn, not only as code. */
const readable = (path: string): boolean => isSvg(path) || fileKind(path) === 'markdown'

function lineView(tokens: Token[], n: number, marked: boolean, typed: number): HTMLElement {
  const el = h('div', { class: 'pc-ln' + (marked ? ' pc-mark' : ''), 'data-n': n })
  const text = h('span', { class: 'pc-tx' + (typed >= 0 ? ' pc-typed' : '') })
  if (typed >= 0) text.style.animationDelay = `${typed * 55}ms`
  for (const [kind, s] of tokens) text.append(kind ? h('span', { class: `tk-${kind}` }, s) : s)
  // an empty line still has height, and copies as one
  if (!tokens.length) text.append('\u200b')
  el.append(text)
  return el
}

/** The lines an edit added; without line numbers, they are looked for in the text. */
function marksOf(hunks: ComputerHunk[], text: string): Set<number> {
  const out = new Set<number>()
  for (const x of hunks) {
    let line = x.line
    if (!line && x.added.some((l) => l.trim())) {
      const at = text.indexOf(x.added.join('\n'))
      line = at < 0 ? 0 : text.slice(0, at).split('\n').length
    }
    // a pure removal marks the place where the lines were
    if (line) for (let i = 0; i < Math.max(1, x.added.length); i++) out.add(line + i)
  }
  return out
}

/** The span that differs between two versions; nothing when most of the file does. */
function changedLines(a: string, b: string): Set<number> {
  const [x, y] = [a.split('\n'), b.split('\n')]
  let top = 0
  while (top < x.length && top < y.length && x[top] === y[top]) top++
  let end = 0
  while (end < x.length - top && end < y.length - top && x[x.length - 1 - end] === y[y.length - 1 - end]) end++
  const out = new Set<number>()
  const last = y.length - end
  if (last - top <= 400) for (let i = top; i < Math.max(top + 1, last); i++) out.add(i + 1)
  return out
}
