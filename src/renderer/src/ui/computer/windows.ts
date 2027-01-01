import { h, icon } from '../dom'

/** The windows of the agent's desktop: drag, resize, minimize, maximize, stacking, and where they were last time. */

/** Fractions of the desktop, so a layout fits any window size. */
export interface Place {
  x: number
  y: number
  w: number
  h: number
}

const LAYOUT_KEY = 'agent-office:computer-layout'
const MIN_W = 320
const MIN_H = 200
/** At least this much of the title bar stays on the desktop. */
const GRIP = 90

function savedLayout(): Record<string, Place> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}')
    return v && typeof v === 'object' ? (v as Record<string, Place>) : {}
  } catch {
    return {}
  }
}

const isPlace = (p: Place | undefined): p is Place => !!p && [p.x, p.y, p.w, p.h].every((n) => typeof n === 'number' && n >= -1 && n <= 2)

export class Win {
  readonly el: HTMLElement
  readonly body = h('div', { class: 'pc-win-body' })
  /** Extra controls on the title bar, before the window's name. */
  readonly tools = h('div', { class: 'pc-win-tools' })
  private titleEl: HTMLElement
  private maxBtn: HTMLButtonElement
  isOpen = false
  minimized = false
  maximized = false
  private place: Place

  constructor(
    readonly id: string,
    readonly name: string,
    initial: Place,
    private desk: Windows,
  ) {
    const saved = savedLayout()[id]
    this.place = isPlace(saved) ? saved : initial
    this.titleEl = h('span', { class: 'pc-win-title' }, name)
    this.maxBtn = h('button', { type: 'button', class: 'pc-dot pc-dot-max', title: 'Aumentar', 'aria-label': `Aumentar ${name}`, onclick: () => this.toggleMax() })
    const bar = h(
      'header',
      { class: 'pc-win-bar' },
      h(
        'div',
        { class: 'pc-dots' },
        h('button', { type: 'button', class: 'pc-dot pc-dot-close', title: 'Fechar', 'aria-label': `Fechar ${name}`, onclick: () => this.close() }),
        h('button', { type: 'button', class: 'pc-dot pc-dot-min', title: 'Minimizar', 'aria-label': `Minimizar ${name}`, onclick: () => this.minimize() }),
        this.maxBtn,
      ),
      this.titleEl,
      this.tools,
    )
    bar.addEventListener('pointerdown', (e) => this.drag(e, bar))
    bar.addEventListener('dblclick', (e) => {
      if (!(e.target as HTMLElement).closest('button')) this.toggleMax()
    })
    this.el = h('section', { class: `pc-win pc-win-${id}`, 'aria-label': name, hidden: true }, bar, this.body)
    for (const side of ['e', 's', 'w', 'se', 'sw'] as const) {
      const grip = h('div', { class: `pc-grip pc-grip-${side}` })
      grip.addEventListener('pointerdown', (e) => this.resize(e, grip, side))
      this.el.append(grip)
    }
    this.el.addEventListener('pointerdown', () => desk.raise(this), true)
    this.el.addEventListener('focusin', () => desk.raise(this))
  }

  setTitle(text: string): void {
    if (this.titleEl.textContent !== text) this.titleEl.textContent = text
  }

  /** On screen and in front. */
  open(): void {
    const appear = !this.isOpen || this.minimized
    this.isOpen = true
    this.minimized = false
    this.el.hidden = false
    this.apply()
    this.desk.raise(this)
    if (appear) {
      this.el.classList.remove('pc-win-in')
      void this.el.offsetWidth
      this.el.classList.add('pc-win-in')
      this.desk.changed()
    }
  }

  close(): void {
    this.isOpen = false
    this.minimized = false
    this.el.hidden = true
    this.desk.left()
  }

  minimize(): void {
    this.minimized = true
    this.el.hidden = true
    this.desk.left()
  }

  toggleMax(): void {
    this.maximized = !this.maximized
    this.maxBtn.title = this.maximized ? 'Voltar ao tamanho' : 'Aumentar'
    this.apply()
  }

  get visible(): boolean {
    return this.isOpen && !this.minimized
  }

  /** Puts the window where its place says, inside the desktop as it is now. */
  apply(): void {
    this.el.classList.toggle('pc-win-max', this.maximized)
    if (this.maximized) {
      this.el.style.cssText = `z-index:${this.el.style.zIndex}`
      return
    }
    const { width, height } = this.desk.size()
    const w = Math.min(width, Math.max(MIN_W, this.place.w * width))
    const hh = Math.min(height, Math.max(MIN_H, this.place.h * height))
    const x = Math.max(GRIP - w, Math.min(width - GRIP, this.place.x * width))
    const y = Math.max(0, Math.min(height - 40, this.place.y * height))
    Object.assign(this.el.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px`, width: `${Math.round(w)}px`, height: `${Math.round(hh)}px` })
  }

  private box(): { x: number; y: number; w: number; h: number } {
    return { x: this.el.offsetLeft, y: this.el.offsetTop, w: this.el.offsetWidth, h: this.el.offsetHeight }
  }

  private track(e: PointerEvent, on: HTMLElement, move: (dx: number, dy: number) => { x: number; y: number; w: number; h: number }): void {
    if (e.button !== 0) return
    e.preventDefault()
    on.setPointerCapture(e.pointerId)
    const [x0, y0] = [e.clientX, e.clientY]
    this.el.classList.add('pc-win-moving')
    const onMove = (m: PointerEvent) => {
      const { width, height } = this.desk.size()
      const b = move(m.clientX - x0, m.clientY - y0)
      this.place = { x: b.x / width, y: b.y / height, w: b.w / width, h: b.h / height }
      this.apply()
    }
    const end = () => {
      on.removeEventListener('pointermove', onMove)
      on.removeEventListener('pointerup', end)
      on.removeEventListener('pointercancel', end)
      this.el.classList.remove('pc-win-moving')
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...savedLayout(), [this.id]: this.place }))
    }
    on.addEventListener('pointermove', onMove)
    on.addEventListener('pointerup', end)
    on.addEventListener('pointercancel', end)
  }

  private drag(e: PointerEvent, bar: HTMLElement): void {
    if (this.maximized || (e.target as HTMLElement).closest('button, input, .pc-tab')) return
    const b = this.box()
    this.track(e, bar, (dx, dy) => ({ ...b, x: b.x + dx, y: b.y + dy }))
  }

  private resize(e: PointerEvent, grip: HTMLElement, side: 'e' | 's' | 'w' | 'se' | 'sw'): void {
    const b = this.box()
    this.track(e, grip, (dx, dy) => {
      const w = side.includes('e') ? b.w + dx : side.includes('w') ? b.w - dx : b.w
      const width = Math.max(MIN_W, w)
      return { x: side.includes('w') ? b.x + b.w - width : b.x, y: b.y, w: width, h: Math.max(MIN_H, side.includes('s') ? b.h + dy : b.h) }
    })
  }
}

export class Windows {
  readonly all = new Map<string, Win>()
  private z = 1
  /** In front now. */
  front: Win | null = null

  constructor(
    /** Where the windows live: under the menu bar, above the dock. */
    readonly area: HTMLElement,
    /** A window opened, closed or came to the front (the dock shows it). */
    readonly changed: () => void,
  ) {
    new ResizeObserver(() => {
      for (const w of this.all.values()) if (w.visible) w.apply()
    }).observe(area)
  }

  add(id: string, name: string, place: Place): Win {
    const w = new Win(id, name, place, this)
    this.all.set(id, w)
    this.area.append(w.el)
    return w
  }

  size(): { width: number; height: number } {
    return { width: this.area.clientWidth || 1, height: this.area.clientHeight || 1 }
  }

  raise(w: Win): void {
    if (this.front === w && w.visible) return
    this.front?.el.classList.remove('pc-win-front')
    this.front = w
    w.el.style.zIndex = String(++this.z)
    w.el.classList.add('pc-win-front')
    this.changed()
  }

  /** The front window left: the next one down takes its place. */
  left(): void {
    const next = [...this.all.values()].filter((w) => w.visible).sort((a, b) => Number(b.el.style.zIndex) - Number(a.el.style.zIndex))[0]
    this.front?.el.classList.remove('pc-win-front')
    this.front = null
    if (next) this.raise(next)
    else this.changed()
  }
}

/** A row of mutually exclusive choices ("Código | Mudanças"). */
export function segmented<T extends string>(label: string, options: [T, string][], pick: (v: T) => void): { el: HTMLElement; set(v: T, shown?: T[]): void } {
  const buttons = options.map(([v, text]) => h('button', { type: 'button', class: 'pc-seg-btn', 'aria-pressed': 'false', onclick: () => pick(v) }, text))
  return {
    el: h('div', { class: 'pc-seg', role: 'group', 'aria-label': label }, buttons),
    set(v, shown) {
      options.forEach(([o], i) => {
        buttons[i].setAttribute('aria-pressed', String(o === v))
        buttons[i].hidden = !!shown && !shown.includes(o)
      })
    },
  }
}

/** Small icon button of a window's toolbar. */
export const toolButton = (name: string, title: string, onclick: () => void): HTMLButtonElement =>
  h('button', { type: 'button', class: 'pc-tool', title, 'aria-label': title, onclick }, icon(name, 14))

export const emptyState = (title: string, text: string): HTMLElement => h('div', { class: 'pc-empty' }, h('strong', {}, title), h('p', {}, text))
