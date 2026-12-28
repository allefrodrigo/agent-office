import './computer.css'
import { appOf, baseName, fileKind, hostOf, isMedia, touchedFiles, type ComputerApp } from '@shared/computer'
import type { AgentSummary, ComputerEntry, ComputerItem } from '@shared/types'
import type { State } from '../../state'
import { announce, asDialog, FocusReturn } from '../a11y'
import { h, icon } from '../dom'
import { portrait } from '../portrait'
import { appIcon, arrowUrl, hourOf, wallpaper } from './art'
import { BrowserApp } from './browser'
import { AgentMouse } from './cursor'
import { errorText, type Desk, type DeskApp } from './desk'
import { EditorApp } from './editor'
import { FeedStore } from './feed'
import { FilesApp, thumb } from './files'
import { ImagesApp } from './images'
import { TerminalApp } from './terminal'
import { Windows } from './windows'

/**
 * The agent's computer, full screen: its desktop with the files, the editor, the terminal, the
 * browser and the pictures of the session. The windows follow what the agent does until you touch
 * something; then the screen is yours, and "Seguir" gives it back.
 */

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

interface Actions {
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
  /** The conversation, beside the screen. */
  talk(agentId: string): void
  openItem(agentId: string, itemId: string): void
}

const APPS: [ComputerApp, string][] = [
  ['files', 'Arquivos'],
  ['editor', 'Editor'],
  ['terminal', 'Terminal'],
  ['browser', 'Navegador'],
  ['images', 'Imagens'],
]
/** Steps shown one by one when several come at once; older ones only update their windows. */
const MAX_STEPS = 3
const STEP_MS = 750
/** Files on the desktop. */
const MAX_ICONS = 10
/** The folder is read again this long after the last change. */
const LOOK_AGAIN_MS = 900
/** Nothing new for this long, and not marked as working: it stopped. */
const PAUSED_MS = 60_000

export class Computer {
  private open_: Screen | null = null

  constructor(
    private root: HTMLElement,
    private state: State,
    private actions: Actions,
  ) {
    state.onChange(() => this.open_?.sync())
  }

  get agentId(): string | null {
    return this.open_?.agentId ?? null
  }

  /** `from`: the monitor on the page, where the screen grows from. */
  open(agentId: string, from?: Rect | null): void {
    if (this.agentId === agentId || !this.state.agents.has(agentId)) return
    this.open_?.remove()
    this.open_ = new Screen(this.root, this.state, agentId, this.actions, from ?? null, () => (this.open_ = null))
  }

  close(): void {
    this.open_?.close()
  }
}

class Screen implements Desk {
  readonly feed: FeedStore
  readonly platform: string
  private el: HTMLElement
  private monitor: HTMLElement
  private desktop = h('div', { class: 'pc-desktop' })
  private area = h('div', { class: 'pc-area' })
  private icons = h('div', { class: 'pc-icons', role: 'group', 'aria-label': 'Arquivos recentes' })
  private notes = h('div', { class: 'pc-notes' })
  private who = h('div', { class: 'pc-who' })
  private follow: HTMLButtonElement
  private clock = h('time', { class: 'pc-clock' })
  private led = h('span', { class: 'dot' })
  private dock = new Map<string, HTMLButtonElement>()
  private windows: Windows
  private files: FilesApp
  private editor: EditorApp
  private terminal: TerminalApp
  private browser: BrowserApp
  private images: ImagesApp
  private apps: Record<ComputerApp, DeskApp>
  private mouse: AgentMouse
  private focus = new FocusReturn()
  private following = true
  private changed: ComputerEntry[] = []
  private steps: ComputerItem[] = []
  private stepping = 0
  /** What the mouse is at. */
  private now: ComputerItem | null = null
  private lookTimer = 0
  private clockTimer = 0
  private closed = false
  /** The folder was read once: from then on, a newer file is something the agent just did. */
  private looked = false
  private whoKey = ''
  private notesKey = ''
  private iconsKey = ''

  constructor(
    root: HTMLElement,
    private state: State,
    readonly agentId: string,
    private actions: Actions,
    private from: Rect | null,
    private gone: () => void,
  ) {
    const a = state.agents.get(agentId)!
    this.platform = state.platform
    this.feed = new FeedStore(
      agentId,
      (items, fresh) => this.onItems(items, fresh),
      () => {
        this.now = null
        Object.values(this.apps).forEach((x) => x.reset())
      },
    )
    this.windows = new Windows(this.area, () => this.syncDock())
    this.files = new FilesApp(this, this.windows)
    this.editor = new EditorApp(this, this.windows)
    this.terminal = new TerminalApp(this, this.windows)
    this.browser = new BrowserApp(this, this.windows)
    this.images = new ImagesApp(this, this.windows)
    this.apps = { files: this.files, editor: this.editor, terminal: this.terminal, browser: this.browser, images: this.images }

    this.follow = h('button', { type: 'button', class: 'pc-follow', onclick: () => this.setFollow(!this.following) })
    const title = h('span', { class: 'pc-plate-name' }, `Computador de ${a.name}`)
    const dock = h(
      'nav',
      { class: 'pc-dock', 'aria-label': 'Programas' },
      APPS.map(([id, name]) => this.dockButton(id, name, () => this.toggle(id))),
      h('span', { class: 'pc-dock-sep', 'aria-hidden': 'true' }),
      this.dockButton('talk', 'Conversar', () => actions.talk(agentId)),
    )
    this.desktop.append(this.icons, this.area, this.notes)
    const screen = h(
      'div',
      { class: 'pc-screen', style: `--pc-arrow:url(${arrowUrl('#ffffff')})` },
      wallpaper(agentId, a.look, hourOf()),
      h('header', { class: 'pc-menubar' }, this.who, this.follow, this.clock),
      this.desktop,
      dock,
    )
    // the arrow also reaches the dock, so it lives over the whole screen
    this.mouse = new AgentMouse(screen, a.look.shirt, a.name)
    screen.append(this.mouse.el)
    this.monitor = h(
      'div',
      { class: 'pc-monitor' },
      screen,
      h(
        'footer',
        { class: 'pc-chin' },
        h('span', { class: 'pc-plate' }, this.led, title),
        h('button', { type: 'button', class: 'pc-off', onclick: () => this.close() }, icon('undo', 13), 'Voltar ao escritório', h('kbd', {}, 'Esc')),
      ),
    )
    asDialog(this.monitor, { title, modal: false })
    this.el = h('div', { class: 'backdrop pc-backdrop' }, this.monitor)
    this.el.addEventListener('pointerdown', (e) => e.target === this.el && this.close())
    this.listen(screen)

    this.focus.save(this.monitor)
    root.append(this.el)
    this.setFollow(true)
    this.sync()
    this.tick()
    this.clockTimer = window.setInterval(() => this.tick(), 10_000)
    this.zoom(false)
    this.monitor.focus({ preventScroll: true })
    announce(`Computador de ${a.name}. Esc volta ao escritório.`)
    this.feed.start()
    this.lookAgain(0)
  }

  // ---------- Desk (what the windows ask for) ----------

  agent(): AgentSummary | undefined {
    return this.state.agents.get(this.agentId)
  }

  changes(): ComputerEntry[] {
    return this.changed
  }

  openFile(path: string): void {
    const full = /^([/\\~]|[a-z]:)/i.test(path) ? path : `${this.feed.root}/${path.replace(/^\.\//, '')}`
    if (isMedia(full)) void this.images.open(full).catch((err) => this.actions.toast(errorText(err), 'err'))
    else void this.editor.open(full)
  }

  openLink(url: string): void {
    this.browser.open(url)
  }

  reveal(path: string, where: 'folder' | 'editor'): void {
    window.office.computerReveal(this.agentId, path, where).then(
      (ok) => ok || this.actions.toast('Não achei o Cursor nem o VS Code neste computador.', 'err'),
      (err) => this.actions.toast(errorText(err), 'err'),
    )
  }

  copy(text: string, done: string): void {
    navigator.clipboard.writeText(text).then(
      () => this.actions.toast(done, 'ok'),
      () => this.actions.toast('Não consegui copiar.', 'err'),
    )
  }

  // ---------- your hands ----------

  private listen(screen: HTMLElement): void {
    // using the computer takes it from the agent: the windows stop moving by themselves
    const mine = (e: Event) => {
      if (e.isTrusted && !(e.target as HTMLElement).closest('.pc-follow, .pc-notes')) this.setFollow(false)
    }
    screen.addEventListener('pointerdown', mine, true)
    screen.addEventListener('wheel', mine, { capture: true, passive: true })
    // links in what it wrote or read stay on this computer
    screen.addEventListener(
      'click',
      (e) => {
        const a = (e.target as HTMLElement).closest('a[data-href]')
        if (!a) return
        e.preventDefault()
        e.stopPropagation()
        const href = a.getAttribute('data-href') ?? ''
        if (/^https?:/i.test(href)) this.openLink(href)
        else if (href && !/^[a-z][\w+.-]+:/i.test(href) && !href.startsWith('#')) this.openFile(decodeSafe(href.replace(/[#?].*$/, '')))
      },
      true,
    )
    this.el.addEventListener('keydown', (e) => this.key(e))
    window.addEventListener('keydown', this.strayKey, true)
  }

  private key(e: KeyboardEvent): void {
    // the office behind must not walk or open its windows with these keys
    if (e.key !== '?') e.stopPropagation()
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    if (this.windows.front === this.images.win && this.images.back()) return
    this.close()
  }

  /** The button that had the focus is gone (a preview closed): the screen takes the keyboard back. */
  private strayKey = (e: KeyboardEvent): void => {
    if (document.activeElement !== document.body || [...document.querySelectorAll('.backdrop')].at(-1) !== this.el) return
    this.monitor.focus({ preventScroll: true })
    this.key(e)
  }

  private setFollow(on: boolean): void {
    const name = this.agent()?.name ?? 'o agente'
    if (on === this.following && this.follow.childElementCount) return
    this.following = on
    this.follow.setAttribute('aria-pressed', String(on))
    this.follow.title = on ? 'As janelas acompanham o trabalho. Mexa em algo para assumir.' : `Voltar a acompanhar ${name}`
    this.follow.replaceChildren(icon(on ? 'eye' : 'play', 13), on ? `Seguindo ${name}` : `Seguir ${name}`)
    if (!on) {
      this.steps = []
      return
    }
    const last = this.lastStep()
    if (last) this.step(last)
  }

  private toggle(id: ComputerApp): void {
    const w = this.apps[id].win
    if (w.visible && this.windows.front === w) return w.minimize()
    if (id === 'files') this.files.open()
    else w.open()
  }

  private dockButton(id: string, name: string, onclick: () => void): HTMLButtonElement {
    const b = h('button', { type: 'button', class: 'pc-dock-btn', onclick }, appIcon(id, 40), h('span', {}, name))
    this.dock.set(id, b)
    return b
  }

  private syncDock(): void {
    if (!this.apps) return
    for (const [id] of APPS) {
      const w = this.apps[id].win
      const b = this.dock.get(id)
      b?.classList.toggle('pc-running', w.isOpen)
      b?.classList.toggle('pc-ahead', w.visible && this.windows.front === w)
      if (w.visible) b?.classList.remove('pc-news')
    }
  }

  // ---------- the agent's hands ----------

  private lastStep(): ComputerItem | undefined {
    return this.feed.list().findLast((i) => appOf(i))
  }

  private onItems(items: ComputerItem[], fresh: boolean): void {
    if (this.closed) return
    for (const app of Object.values(this.apps)) app.update(items)
    if (fresh) {
      const say = items.findLast((i) => i.kind === 'say' && !i.mine)
      if (say?.kind === 'say') this.mouse.say(say.text)
      this.queue(items.filter((i) => appOf(i)))
    } else this.arrange()
    if (items.some((i) => i.done && i.kind !== 'say' && i.kind !== 'read' && i.kind !== 'find')) this.lookAgain()
    this.drawIcons()
    this.sync()
  }

  /** The screen as the agent left it: its last files in the editor, the terminal, and in front what it did last. */
  private arrange(): void {
    const items = this.feed.list()
    this.desktop.querySelector('.pc-nothing')?.remove()
    const last = this.lastStep()
    if (!last) {
      this.area.append(
        h(
          'div',
          { class: 'pc-nothing' },
          h('strong', {}, this.feed.found ? 'Nada feito ainda' : 'Este computador acabou de ligar'),
          h('p', {}, 'Quando o agente trabalhar, os arquivos, comandos, páginas e imagens aparecem aqui ao vivo. A pasta do projeto já abre em Arquivos.'),
        ),
      )
      return
    }
    const files = touchedFiles(items).filter((f) => !isMedia(f.path))
    const wrote = files.filter((f) => f.wrote)
    if (files.length) {
      this.editor.restore((wrote.length ? wrote : files).map((f) => f.path))
      this.editor.win.open()
    }
    if (items.some((i) => i.kind === 'command' || i.kind === 'find')) this.terminal.win.open()
    this.step(last)
  }

  private queue(items: ComputerItem[]): void {
    for (const it of items) {
      const i = this.steps.findIndex((s) => s.id === it.id)
      if (i >= 0) this.steps[i] = it
      else this.steps.push(it)
    }
    this.steps = this.steps.slice(-MAX_STEPS)
    if (!this.stepping) this.next()
  }

  private next(): void {
    this.stepping = 0
    const it = this.steps.shift()
    if (!it || this.closed) return
    this.step(it)
    this.stepping = window.setTimeout(() => this.next(), STEP_MS)
  }

  /** The mouse goes to what this item touches; while following, its window comes to the front and moves along. */
  private step(it: ComputerItem): void {
    const id = appOf(it)
    if (!id) return
    this.desktop.querySelector('.pc-nothing')?.remove()
    this.now = it
    const app = this.apps[id]
    const a = this.agent()
    if (a) this.mouse.setDoing(this.doing(a))
    if (this.following) {
      // the window comes forward without taking the keyboard from whoever is typing beside it
      app.win.open()
      this.dock.get(id)?.classList.remove('pc-news')
    } else if (!app.win.visible) this.dock.get(id)?.classList.add('pc-news')
    const dockBtn = () => this.dock.get(id) ?? null
    if (app.win.visible) app.show(it, this.following)
    this.mouse.go(() => (app.win.visible ? app.show(it, false) ?? app.win.body : dockBtn()))
  }

  // ---------- what surrounds the windows ----------

  /** Agent, permission or result changed. */
  sync(): void {
    if (this.closed) return
    const a = this.agent()
    if (!a) {
      this.actions.toast('Esse agente saiu do escritório.')
      this.close()
      return
    }
    const key = [a.name, a.status, a.activity, a.worktree?.branch, JSON.stringify(a.look)].join('|')
    if (key !== this.whoKey) {
      // it started or stopped something: the transcript has it by now
      if (this.whoKey) this.feed.poke()
      this.whoKey = key
      this.led.className = `dot dot-${a.status}`
      this.who.replaceChildren(
        portrait(a.look, 22),
        h('strong', {}, a.name),
        h('span', { class: `dot dot-${a.status}` }),
        h('span', { class: 'pc-doing', title: a.activity }, a.activity),
        a.worktree ? h('span', { class: 'pc-branch', title: `Cópia do projeto: ${a.worktree.branch}` }, icon('branch', 12), h('span', {}, a.worktree.branch)) : '',
      )
    }
    this.mouse.setDoing(this.doing(a))
    this.drawNotes(a)
  }

  private drawNotes(a: AgentSummary): void {
    const { permissions, results } = this.state.itemsFor(a.id)
    const p = permissions[0]
    const r = results[0]
    const key = `${p?.id ?? ''}|${r?.id ?? ''}`
    if (key === this.notesKey) return
    this.notesKey = key
    const note = (title: string, text: string, label: string, onclick: () => void) =>
      h('div', { class: 'pc-notice', role: 'status' }, portrait(a.look, 30), h('div', {}, h('strong', {}, title), h('p', {}, text)), h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick }, label))
    this.notes.replaceChildren(
      ...(p ? [note(`${a.name} precisa de você`, p.title, 'Responder', () => this.actions.openItem(a.id, p.id))] : []),
      ...(r ? [note(r.isError ? `${a.name} teve um problema` : `${a.name} terminou`, r.isError ? 'Veja o que aconteceu.' : 'O resultado está pronto.', 'Ler', () => this.actions.openItem(a.id, r.id))] : []),
    )
  }

  /** The last files and pictures, on the desktop itself. */
  private drawIcons(): void {
    const media = this.changed.filter((c) => c.status !== 'deleted')
    const known = new Set(media.map((c) => c.path))
    const read = touchedFiles(this.feed.list())
      .filter((f) => f.wrote && !known.has(f.path))
      .map((f): ComputerEntry => ({ name: f.path.split(/[\\/]/).pop() ?? f.path, path: f.path, dir: false, modified: f.t }))
    const list = [...media, ...read].sort((x, y) => (y.modified ?? 0) - (x.modified ?? 0)).slice(0, MAX_ICONS)
    const key = list.map((e) => e.path + (isMedia(e.path) ? e.modified : '')).join('|')
    if (key === this.iconsKey) return
    const before = this.iconsKey
    this.iconsKey = key
    this.icons.replaceChildren(
      ...list.map((e) =>
        h('button', { type: 'button', class: 'pc-icon' + (before && !before.includes(e.path) ? ' pc-icon-new' : ''), title: e.path, onclick: () => this.openFile(e.path) }, thumb(e, 40), h('span', {}, breakable(e.name))),
      ),
    )
  }

  /** Reads the changes and the pictures of the folder again, once things settle. */
  private lookAgain(ms = LOOK_AGAIN_MS): void {
    clearTimeout(this.lookTimer)
    this.lookTimer = window.setTimeout(async () => {
      const [changes, media] = await Promise.all([window.office.computerChanges(this.agentId).catch(() => null), window.office.computerMedia(this.agentId).catch(() => null)])
      if (this.closed) return
      const first = !this.looked
      if (changes) this.compare(changes)
      if (media) this.newPicture(media, first)
      this.files.refresh()
      this.drawIcons()
    }, ms)
  }

  /** A picture or a video a command just made opens by itself, like the one it looks at. */
  private newPicture(media: ComputerEntry[], first: boolean): void {
    const newest = media[0]
    const known = this.images.has(newest)
    this.images.setMedia(media)
    if (first || !newest || known) return
    this.queue([{ kind: 'read', id: `made:${newest.path}`, t: newest.modified ?? Date.now(), done: true, path: newest.path }])
  }

  /** What the mouse says it is doing, from what is on screen. */
  private doing(a: AgentSummary): string {
    if (a.status === 'waiting') return 'esperando você'
    const busy = a.status === 'working' || a.status === 'starting'
    const it = this.now ?? this.lastStep()
    if (!it) return busy ? a.activity : 'em pausa'
    if (!busy && Date.now() - it.t > PAUSED_MS) return 'em pausa'
    switch (it.kind) {
      case 'write':
        return `editando ${baseName(it.path)}`
      case 'read':
        return `${isMedia(it.path) ? 'vendo' : 'lendo'} ${baseName(it.path)}`
      case 'command':
        return it.note ?? 'rodando um comando'
      case 'find':
        return 'procurando nos arquivos'
      case 'page':
        return `lendo ${hostOf(it.url)}`
      case 'search':
        return 'buscando na web'
      default:
        return a.activity
    }
  }

  /** Files a command wrote (a script, a formatter) are not in the session as edits: they show by the folder. */
  private compare(changes: ComputerEntry[]): void {
    const before = this.looked ? new Map(this.changed.map((c) => [c.path, c.modified])) : null
    this.changed = changes
    this.looked = true
    const text = changes.filter((c) => c.status !== 'deleted' && fileKind(c.path) !== 'binary' && !isMedia(c.path))
    if (!before) {
      // the screen just opened, and the session itself had no edit to show
      if (!this.editor.busy && text.length) {
        this.editor.restore(text.map((c) => c.path))
        this.editor.win.open()
        const last = this.lastStep()
        if (last && this.following) this.step(last)
      }
      return
    }
    const edits = this.feed.list().slice(-20)
    const moved = text.filter((c) => c.modified !== before.get(c.path) && !edits.some((i) => i.kind === 'write' && i.path === c.path))
    this.queue(
      moved
        .slice(0, MAX_STEPS)
        .reverse()
        .map((c): ComputerItem => ({ kind: 'write', id: `folder:${c.path}`, t: c.modified ?? Date.now(), done: true, path: c.path, created: !before.has(c.path), hunks: [] })),
    )
  }

  private tick(): void {
    const a = this.agent()
    if (a) this.mouse.setDoing(this.doing(a))
    this.clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  }

  // ---------- in and out ----------

  /** Grows from the monitor on the desk, and goes back into it. */
  private zoom(out: boolean): Animation | null {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    const r = this.monitor.getBoundingClientRect()
    const f = this.from
    const small = f && r.width ? `translate(${f.left + f.width / 2 - r.left - r.width / 2}px, ${f.top + f.height / 2 - r.top - r.height / 2}px) scale(${Math.max(0.03, f.width / r.width)})` : 'scale(0.96)'
    const frames = [
      { transform: small, opacity: f ? 0.6 : 0 },
      { transform: 'none', opacity: 1 },
    ]
    return this.monitor.animate(out ? frames.reverse() : frames, { duration: out ? 200 : 320, easing: out ? 'cubic-bezier(0.5, 0, 0.8, 0.4)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: out ? 'forwards' : 'none' })
  }

  close(): void {
    if (this.closed) return
    this.stop()
    const done = () => this.remove()
    this.el.classList.add('pc-leaving')
    const a = this.zoom(true)
    if (a) void a.finished.then(done, done)
    else done()
  }

  private stop(): void {
    this.closed = true
    window.removeEventListener('keydown', this.strayKey, true)
    this.feed.stop()
    this.mouse.stop()
    clearTimeout(this.stepping)
    clearTimeout(this.lookTimer)
    clearInterval(this.clockTimer)
    this.gone()
  }

  remove(): void {
    if (!this.closed) this.stop()
    this.el.remove()
    this.focus.restore(this.monitor)
  }
}

/** "computer.test.ts" may go to a second line after a dot, a dash or an underscore, not in the middle of "ts". */
const breakable = (name: string): (string | HTMLElement)[] => name.split(/(?<=[._-])/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]))

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
