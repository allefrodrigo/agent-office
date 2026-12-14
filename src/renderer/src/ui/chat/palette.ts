import { botStatusLine, itemPreview } from '@shared/bots-view'
import { floorSections, INBOX_FILTER_LABEL, matchScore, withBots, type InboxFilter } from '@shared/chat-nav'
import type { ThreadHit } from '@shared/types'
import { modalA11y } from '../a11y'
import { h, icon } from '../dom'
import { botAvatar } from './avatar'
import { channelStore } from './channels/store'
import { threadRows } from './inbox'
import { chatStore } from './store'
import { botNow, chatError, floorChip, floorChoices, floorName, floorTint, type ChatCtx } from './util'

// "Ir para…" (⌘K): uma busca só para bots, canais, andares e telas de todos os andares, e, a
// partir de duas letras, o que foi dito nas conversas. ↑/↓ escolhem, Enter abre, Esc fecha.

export interface PaletteCtx extends ChatCtx {
  /** Where the palette opens: the Chat's backdrop, over the screen. */
  host: HTMLElement
  select(threadId: string, itemId?: string): void
  openInbox(filter: InboxFilter): void
  openAutomations(floor?: string): void
  openConnections(): void
  newBot(floor?: string): void
  /** Opens the floor's folder in the sidebar and scrolls to it. */
  revealFloor(floor: string): void
}

interface Option {
  key: string
  group: string
  label: string
  sub?: string
  subTone?: string
  floor?: string
  lead: HTMLElement
  score: number
  t: number
  run(): void
}

/** Search in the threads waits this long after the last key. */
const SEARCH_MS = 220
const THREADS_MAX = 8
const HITS_MAX = 6

export class CommandPalette {
  private overlay: HTMLElement | null = null
  private input!: HTMLInputElement
  private listEl!: HTMLElement
  private options: Option[] = []
  private active = 0
  private hits: ThreadHit[] = []
  private hitsFor = ''
  private searching = false
  private timer = 0
  private token = 0

  constructor(private ctx: PaletteCtx) {}

  get isOpen(): boolean {
    return this.overlay !== null
  }

  toggle(): void {
    if (this.overlay) this.close()
    else this.open()
  }

  open(): void {
    if (this.overlay) return this.input.focus()
    const title = h('h2', { class: 'sr-only' }, 'Ir para')
    this.input = h('input', {
      class: 'ch-pal-input',
      type: 'text',
      placeholder: 'Ir para um bot, canal, andar ou tela…',
      spellcheck: false,
      autocomplete: 'off',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'ch-pal-list',
      'aria-autocomplete': 'list',
      'aria-label': 'Ir para',
    })
    this.listEl = h('div', { class: 'ch-pal-list', id: 'ch-pal-list', role: 'listbox', 'aria-label': 'Resultados' })
    const box = h(
      'div',
      { class: 'ch-palette' },
      title,
      h('div', { class: 'ch-pal-search' }, icon('search', 17), this.input, h('kbd', { class: 'ch-kbd' }, '⌘K')),
      this.listEl,
      h(
        'div',
        { class: 'ch-pal-foot', 'aria-hidden': 'true' },
        h('span', {}, h('kbd', { class: 'ch-kbd' }, '↑'), h('kbd', { class: 'ch-kbd' }, '↓'), 'navegar'),
        h('span', {}, h('kbd', { class: 'ch-kbd' }, '↵'), 'abrir'),
        h('span', {}, h('kbd', { class: 'ch-kbd' }, 'esc'), 'fechar'),
      ),
    )
    const overlay = h('div', { class: 'backdrop ch-pal-backdrop' }, box)
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) this.close()
    })
    overlay.addEventListener('keydown', (e) => this.onKey(e))
    this.input.addEventListener('input', () => {
      this.active = 0
      this.schedule()
      this.draw()
    })
    this.overlay = overlay
    this.hits = []
    this.hitsFor = ''
    modalA11y(overlay, box, title)
    this.ctx.host.append(overlay)
    this.draw()
    this.input.focus()
  }

  close(): void {
    clearTimeout(this.timer)
    this.token++
    this.overlay?.remove()
    this.overlay = null
  }

  private onKey(e: KeyboardEvent): void {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      this.close()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!this.options.length) return
      const n = this.options.length
      this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
      this.paintActive(true)
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      this.choose(this.active)
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      this.close()
    } else if (e.key === 'Tab') {
      e.preventDefault()
    }
  }

  private choose(i: number): void {
    const o = this.options[i]
    if (!o) return
    this.close()
    o.run()
  }

  /** From two letters on, the threads are searched too (in the main process). */
  private schedule(): void {
    clearTimeout(this.timer)
    const q = this.input.value.trim()
    if (q.length < 2) {
      this.hits = []
      this.hitsFor = ''
      this.searching = false
      return
    }
    if (q === this.hitsFor) return
    const token = ++this.token
    this.searching = true
    this.timer = window.setTimeout(async () => {
      try {
        const hits = await window.office.searchBots(q)
        if (token !== this.token) return
        this.hits = hits
      } catch (err) {
        if (token !== this.token) return
        this.hits = []
        this.ctx.toast(chatError(err), 'err')
      }
      this.hitsFor = q
      this.searching = false
      this.draw()
    }, SEARCH_MS)
  }

  // ---------- the options ----------

  private build(): Option[] {
    const state = this.ctx.state
    const q = this.input.value.trim()
    const out: Option[] = []
    const times = new Map(threadRows(state).map((r) => [r.id, r.t]))

    // bots and channels of every floor
    const threads: Option[] = []
    for (const b of chatStore.bots) {
      const score = matchScore(b.name, q, floorName(state, b.floor))
      if (!score) continue
      const now = botNow(state, b)
      const line = botStatusLine(b, now.agent, now.pending, null, Date.now(), chatStore.last(b.id))
      threads.push({
        key: b.id,
        group: q ? 'Bots e canais' : 'Recentes',
        label: b.name,
        sub: b.hidden ? `escondido · ${line.text}` : line.text,
        subTone: line.tone,
        floor: b.floor,
        lead: botAvatar(b, now.state, 30),
        score,
        t: times.get(b.id) ?? b.createdAt,
        run: () => this.ctx.select(b.id),
      })
    }
    for (const c of channelStore.channels) {
      const score = matchScore(c.name, q, floorName(state, c.floor))
      if (!score) continue
      const last = channelStore.last(c.id)
      threads.push({
        key: c.id,
        group: q ? 'Bots e canais' : 'Recentes',
        label: `#${c.name}`,
        sub: last ? itemPreview(last) : c.topic || 'Canal',
        floor: c.floor,
        lead: h('span', { class: 'ch-pal-hash', 'aria-hidden': 'true' }, '#'),
        score,
        t: times.get(c.id) ?? c.createdAt,
        run: () => this.ctx.select(c.id),
      })
    }
    threads.sort((a, b) => b.score - a.score || b.t - a.t)
    out.push(...threads.slice(0, THREADS_MAX))

    // floors with bots (only when looking for something: with nothing typed, the sidebar shows them)
    if (q) {
      for (const f of withBots(floorSections(floorChoices(state), chatStore.bots, channelStore.channels, true))) {
        const score = matchScore(f.name, q)
        if (!score) continue
        const lead = h('span', { class: 'ch-pal-folder', style: `--floor: ${floorTint(state, f.id)}` }, icon('folder', 17))
        out.push({ key: `floor:${f.id}`, group: 'Andares', label: f.name, sub: 'Abrir a pasta na lateral', lead, score, t: 0, run: () => this.ctx.revealFloor(f.id) })
      }
    }

    // the Chat's screens
    const screens: [string, string, string, () => void][] = [
      ...(['all', 'waiting', 'running', 'failed'] as InboxFilter[]).map(
        (f) =>
          [
            f === 'all' ? 'Novidades' : INBOX_FILTER_LABEL[f],
            f === 'all' ? 'inbox' : f === 'waiting' ? 'bell' : f === 'running' ? 'play' : 'alert',
            f === 'all' ? 'O que os bots disseram, em todos os andares' : 'Na caixa de Novidades',
            () => this.ctx.openInbox(f),
          ] as [string, string, string, () => void],
      ),
      ['Automações', 'spark', 'A agenda e os eventos de todos os bots', () => this.ctx.openAutomations('all')],
      ['Conexões', 'plug', 'Quais servidores MCP cada bot enxerga', () => this.ctx.openConnections()],
      ['Novo bot', 'plus', 'Criar um bot a partir de um modelo', () => this.ctx.newBot()],
    ]
    for (const [label, ic, sub, run] of screens) {
      const score = matchScore(label, q)
      if (!score) continue
      out.push({ key: `screen:${label}`, group: 'Telas', label, sub, lead: h('span', { class: 'ch-pal-icon' }, icon(ic, 17)), score, t: 0, run })
    }

    // what was said in the threads
    if (q.length >= 2 && this.hitsFor === q) {
      for (const hit of this.hits.slice(0, HITS_MAX)) {
        const b = chatStore.bot(hit.threadId)
        const c = b ? undefined : channelStore.channel(hit.threadId)
        out.push({
          key: `hit:${hit.threadId}:${hit.item.id}`,
          group: 'Nas conversas',
          label: b?.name ?? (c ? `#${c.name}` : 'Conversa'),
          sub: itemPreview(hit.item),
          floor: b?.floor ?? c?.floor,
          lead: h('span', { class: 'ch-pal-icon' }, icon('message', 16)),
          score: 1,
          t: hit.item.t,
          run: () => this.ctx.select(hit.threadId, hit.item.id),
        })
      }
    }
    return out
  }

  private draw(): void {
    this.options = this.build()
    if (this.active >= this.options.length) this.active = 0
    const rows: HTMLElement[] = []
    let group = ''
    this.options.forEach((o, i) => {
      if (o.group !== group) {
        group = o.group
        rows.push(h('div', { class: 'ch-pal-group', role: 'presentation' }, group))
      }
      const el = h(
        'div',
        {
          class: 'ch-pal-opt',
          id: `ch-pal-${i}`,
          role: 'option',
          'aria-selected': 'false',
          onclick: () => this.choose(i),
        },
        o.lead,
        h(
          'span',
          { class: 'ch-pal-text' },
          h('span', { class: 'ch-pal-label' }, o.label, o.floor ? floorChip(this.ctx.state, o.floor) : null),
          o.sub ? h('span', { class: `ch-pal-sub${o.subTone ? ` tone-${o.subTone}` : ''}` }, o.sub) : null,
        ),
        h('span', { class: 'ch-pal-enter', 'aria-hidden': 'true' }, '↵'),
      )
      el.addEventListener('mousemove', () => {
        if (this.active === i) return
        this.active = i
        this.paintActive(false)
      })
      rows.push(el)
    })
    const q = this.input.value.trim()
    if (!this.options.length) rows.push(h('p', { class: 'ch-pal-empty' }, this.searching ? 'Procurando nas conversas…' : `Nada com "${q}".`))
    else if (this.searching) rows.push(h('p', { class: 'ch-pal-empty small' }, 'Procurando nas conversas…'))
    this.listEl.replaceChildren(...rows)
    this.paintActive(true)
  }

  private paintActive(scroll: boolean): void {
    const opts = [...this.listEl.querySelectorAll<HTMLElement>('.ch-pal-opt')]
    opts.forEach((el, i) => el.setAttribute('aria-selected', String(i === this.active)))
    const on = opts[this.active]
    if (on) {
      this.input.setAttribute('aria-activedescendant', on.id)
      if (scroll) on.scrollIntoView({ block: 'nearest' })
    } else this.input.removeAttribute('aria-activedescendant')
  }
}
