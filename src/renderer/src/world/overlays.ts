import * as THREE from 'three'
import { botTagTitle, type BotTagInfo } from './bot-tag'
import type { PixelEngine } from '../pixel/engine'

export type BubbleKind = 'work' | 'wait' | 'done' | 'error' | 'idle' | 'talk'

/** HTML name tag + speech bubble that follows a 3D anchor. */
export class Tag {
  readonly el: HTMLDivElement
  private nameEl: HTMLSpanElement
  private dotEl: HTMLSpanElement
  private bubbleEl: HTMLDivElement
  private helpersEl: HTMLSpanElement
  private accountEl: HTMLSpanElement
  /** The "bot" chip, made the first time the agent turns out to run a bot. */
  private botEl: HTMLButtonElement | null = null
  private botKey = ''
  private onBot: (() => void) | null = null
  /** "Ver a tela", made the first time you come near the agent's desk. */
  private screenEl: HTMLButtonElement | null = null
  /** "Ver a tela" is showing: this tag goes over the others, your own name included. */
  inFront = false
  private bubbleText = ''
  private bubbleKind: BubbleKind | null = null
  hidden = false

  constructor(
    readonly anchor: THREE.Object3D,
    name: string,
    you = false,
    onClick?: () => void,
  ) {
    this.el = document.createElement('div')
    this.el.className = 'tag' + (you ? ' tag-you' : '')
    this.bubbleEl = document.createElement('div')
    this.bubbleEl.className = 'bubble hidden'
    const pill = document.createElement('div')
    pill.className = 'tag-pill'
    this.dotEl = document.createElement('span')
    this.dotEl.className = 'dot'
    this.nameEl = document.createElement('span')
    this.nameEl.textContent = name
    this.helpersEl = document.createElement('span')
    this.helpersEl.className = 'helpers hidden'
    this.accountEl = document.createElement('span')
    this.accountEl.className = 'tag-account hidden'
    pill.append(this.dotEl, this.nameEl, this.accountEl, this.helpersEl)
    this.el.append(this.bubbleEl, pill)
    if (onClick) {
      pill.addEventListener('click', onClick)
      this.bubbleEl.addEventListener('click', onClick)
    }
  }

  setName(name: string): void {
    if (this.nameEl.textContent !== name) this.nameEl.textContent = name
  }

  /** Subagents working for this agent; 0 hides the counter. */
  setHelpers(n: number): void {
    const text = n ? `+${n}` : ''
    if (this.helpersEl.textContent === text) return
    this.helpersEl.textContent = text
    this.helpersEl.className = n ? 'helpers' : 'helpers hidden'
    this.helpersEl.title = n === 1 ? '1 ajudante trabalhando' : `${n} ajudantes trabalhando`
  }

  /** The account the agent runs on, as a tinted chip; null hides it. */
  setAccount(name: string | null, color = ''): void {
    const key = name ? `${name}|${color}` : ''
    if (this.accountEl.dataset.key === key) return
    this.accountEl.dataset.key = key
    this.accountEl.textContent = name ?? ''
    this.accountEl.className = name ? 'tag-account' : 'tag-account hidden'
    this.accountEl.style.setProperty('--acct', color)
    this.accountEl.title = name ? `Conta ${name}` : ''
  }

  /**
   * The "bot" chip in the bot's color, for an agent of the Chat; null hides it. Clicking the
   * chip runs `onClick` instead of the tag's own click.
   */
  setBot(bot: BotTagInfo | null, onClick?: () => void): void {
    this.onBot = onClick ?? null
    const key = bot ? `${bot.name}|${bot.color}` : ''
    if (key === this.botKey) return
    this.botKey = key
    if (!bot) {
      this.botEl?.classList.add('hidden')
      return
    }
    if (!this.botEl) {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'tag-bot'
      chip.textContent = 'bot'
      chip.addEventListener('click', (e) => {
        e.stopPropagation()
        this.onBot?.()
      })
      this.nameEl.after(chip)
      this.botEl = chip
    }
    const title = botTagTitle(bot)
    this.botEl.classList.remove('hidden')
    this.botEl.title = title
    this.botEl.setAttribute('aria-label', title)
    this.botEl.style.setProperty('--bot', bot.color)
  }

  /** "Ver a tela" under the name, while you are by the agent's desk or over its monitor. */
  setScreen(on: boolean, onClick?: () => void): void {
    this.inFront = on
    if (!this.screenEl) {
      if (!on || !onClick) return
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'tag-screen'
      const key = document.createElement('kbd')
      key.textContent = 'O'
      b.append('Ver a tela', key)
      b.addEventListener('click', onClick)
      this.el.append(b)
      this.screenEl = b
    }
    this.screenEl.classList.toggle('hidden', !on)
  }

  setDot(status: string): void {
    const cls = `dot dot-${status}`
    if (this.dotEl.className !== cls) this.dotEl.className = cls
  }

  setBubble(text: string | null, kind: BubbleKind = 'work'): void {
    if (text === this.bubbleText && kind === this.bubbleKind) return
    this.bubbleText = text ?? ''
    this.bubbleKind = kind
    if (!text) {
      this.bubbleEl.className = 'bubble hidden'
      return
    }
    this.bubbleEl.className = `bubble bubble-${kind}`
    this.bubbleEl.textContent = text
  }
}

export class Overlays {
  private tags = new Set<Tag>()
  private labels: { el: HTMLDivElement; pos: THREE.Vector3; floor: number }[] = []
  private tmp = new THREE.Vector3()
  /** Floor on screen: labels of other floors hide. */
  floor = 0

  constructor(
    private root: HTMLElement,
    private engine: PixelEngine,
  ) {}

  /** HTML elements following the world: name tags plus zone labels. */
  get count(): number {
    return this.tags.size + this.labels.length
  }

  add(tag: Tag): Tag {
    this.tags.add(tag)
    this.root.appendChild(tag.el)
    return tag
  }

  remove(tag: Tag): void {
    this.tags.delete(tag)
    tag.el.remove()
  }

  label(text: string, x: number, z: number, floor = 0): void {
    const el = document.createElement('div')
    el.className = 'zone-label'
    el.textContent = text
    this.root.prepend(el)
    this.labels.push({ el, pos: new THREE.Vector3(x, 0, z), floor })
  }

  /** Drops the labels of a floor that is being rebuilt. */
  clearLabels(floor: number): void {
    for (const l of this.labels) if (l.floor === floor) l.el.remove()
    this.labels = this.labels.filter((l) => l.floor !== floor)
  }

  update(): void {
    for (const l of this.labels) {
      l.el.style.display = l.floor === this.floor ? '' : 'none'
      if (l.floor !== this.floor) continue
      const p = this.engine.project(l.pos)
      l.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`
    }
    for (const t of this.tags) {
      t.anchor.getWorldPosition(this.tmp)
      const p = this.engine.project(this.tmp)
      t.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`
      t.el.style.zIndex = String((t.inFront ? 10_000 : 1000) + p.y)
      t.el.style.display = t.hidden ? 'none' : ''
    }
  }
}
