import { h } from '../dom'
import { arrowUrl } from './art'

/** How long something the agent says stays by its mouse. */
const SAY_MS = 7000

/** The agent's mouse on its own screen: an arrow in its color, with its name, going to what it touches. */
export class AgentMouse {
  readonly el: HTMLElement
  private name: HTMLElement
  private doing = h('span', { class: 'pc-mouse-doing' })
  private bubble = h('div', { class: 'pc-mouse-say', hidden: true })
  private target: (() => HTMLElement | null) | null = null
  private at = ''
  private timer: number
  private quiet = 0

  constructor(
    /** What the arrow moves over: positions are measured from its corner. */
    private area: HTMLElement,
    color: string,
    name: string,
  ) {
    this.name = h('strong', {}, name)
    const img = h('img', { src: arrowUrl(color), alt: '', width: 20, height: 28, draggable: 'false' })
    this.el = h('div', { class: 'pc-mouse', 'aria-hidden': 'true' }, img, h('div', { class: 'pc-mouse-tag', style: `--shirt:${color}` }, this.name, this.doing), this.bubble)
    // windows get dragged, lists scroll: the arrow stays with what it points at
    this.timer = window.setInterval(() => this.place(), 250)
  }

  stop(): void {
    clearInterval(this.timer)
    clearTimeout(this.quiet)
  }

  setDoing(text: string): void {
    if (this.doing.textContent !== text) this.doing.textContent = text
  }

  /** Goes to an element (looked up again at each step, since windows redraw) and clicks it. */
  go(target: () => HTMLElement | null, click = true): void {
    this.target = target
    this.place()
    if (!click) return
    this.el.classList.remove('pc-mouse-click')
    void this.el.offsetWidth
    this.el.classList.add('pc-mouse-click')
  }

  /** The first line of what it wrote to you, beside the arrow for a moment. */
  say(text: string): void {
    const line = text.replace(/[*_`#>]/g, '').split('\n').find((l) => l.trim())?.trim()
    if (!line) return
    this.bubble.textContent = line.length > 150 ? line.slice(0, 149) + '…' : line
    this.bubble.hidden = false
    clearTimeout(this.quiet)
    this.quiet = window.setTimeout(() => (this.bubble.hidden = true), SAY_MS)
  }

  private place(): void {
    const el = this.target?.()
    if (!el?.isConnected) return
    const a = this.area.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || !a.width) return
    // a big target (a page, a list) is pointed at near its top; a small one, at its middle
    const x = r.left + Math.min(r.width * 0.5, r.height > 80 ? r.width * 0.42 : 130)
    const y = r.top + Math.min(r.height * 0.6, 150)
    // what it points at may have scrolled away: the arrow stays inside the window
    const w = el.closest('.pc-win-body')?.getBoundingClientRect() ?? a
    const px = Math.round(Math.max(w.left - a.left + 6, Math.min(Math.min(w.right, a.right) - a.left - 40, x - a.left)))
    const py = Math.round(Math.max(w.top - a.top + 6, Math.min(Math.min(w.bottom, a.bottom) - a.top - 40, y - a.top)))
    const at = `translate(${px}px, ${py}px)`
    if (at === this.at) return
    this.at = at
    this.el.style.transform = at
    this.el.classList.toggle('pc-mouse-left', px > a.width * 0.66)
    this.el.classList.toggle('pc-mouse-up', py > a.height * 0.72)
  }
}
