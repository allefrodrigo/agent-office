import {
  badgeText,
  botAutomations,
  botStatusLine,
  botsOnFloor,
  itemPreview,
  listTime,
  nextAutomation,
  reorderBots,
  sortBots,
} from '@shared/bots-view'
import { isFloorChannel } from '@shared/bots-mentions'
import { floorSections, folderOpen, inboxCounts, withBots, type FloorSection, type InboxFilter } from '@shared/chat-nav'
import type { Bot, Channel } from '@shared/types'
import { arrowList, keepFocus, rove } from '../a11y'
import { h, icon } from '../dom'
import { confirmDialog } from '../modals'
import { phoneClose } from '../phone'
import { botAvatar } from './avatar'
import { deleteChannel } from './channels/form'
import { channelStore } from './channels/store'
import { threadRows } from './inbox'
import { showMenu, type MenuItem } from './menu'
import { chatStore } from './store'
import { botAgent, botNow, chatError, floorChoices, floorTint, type ChatCtx } from './util'

// A lateral do Chat (beta.15): no topo "Ir para…" (⌘K) e os atalhos Novidades, Esperando você e
// Rodando agora; depois cada andar com bots como uma pasta na cor dele, com "Bots" e "Canais"
// dentro (o "＋" da pasta cria ali; andar sem bot não aparece, o "＋ Novo bot" escolhe o andar); no pé, Automações, Conexões e "＋ Novo bot". Arrastar reordena os bots
// de um andar; o botão direito abre o menu do bot ou do canal. Docs: chat-de-bots.md ("Layout").

export interface SidebarCtx extends ChatCtx {
  host: HTMLElement
  selected(): string | null
  /** Opens a bot's or a channel's thread. */
  select(threadId: string, itemId?: string): void
  /** "＋ Novo bot" (the footer) or the folder's "＋" (that floor). */
  newBot(floor?: string): void
  newChannel(floor?: string): void
  editChannel(channelId: string): void
  /** The selected bot or channel went away (deleted, hidden). */
  removed(threadId: string): void
  /** Novidades, on one of its tabs. */
  openInbox(filter: InboxFilter): void
  /** The inbox's tab while it is on screen; null otherwise. */
  inbox(): InboxFilter | null
  openAutomations(floor?: string): void
  openConnections(): void
  screen(): 'automations' | 'connections' | null
  openPalette(): void
  close(): void
}

/** localStorage: the folders the player opened or closed, `{ [floor | floor/bots | floor/channels]: open }`. */
const FOLDERS_KEY = 'agent-office:chat-folders'

/** The top shortcuts: a tab of Novidades each. */
const SHORTCUTS: { filter: InboxFilter; label: string; icon: string }[] = [
  { filter: 'all', label: 'Novidades', icon: 'inbox' },
  { filter: 'waiting', label: 'Esperando você', icon: 'bell' },
  { filter: 'running', label: 'Rodando agora', icon: 'play' },
]

function loadFolders(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? '{}') as unknown
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

export class ChatSidebar {
  readonly el: HTMLElement
  readonly heading: HTMLHeadingElement
  private nav: HTMLElement
  private autosBtn: HTMLButtonElement
  private connBtn: HTMLButtonElement
  private showHidden = false
  private folders = loadFolders()
  private dragId: string | null = null
  /** A render asked for while a row is being dragged: done on drop. */
  private dirty = false

  constructor(private ctx: SidebarCtx) {
    this.heading = h('h1', { class: 'ch-title' }, 'Chat')
    this.nav = h('nav', { class: 'ch-side-scroll', 'aria-label': 'Andares, bots e canais' })
    arrowList(this.nav, '.ch-nav-item')
    this.nav.addEventListener('keydown', (e) => this.onTreeKey(e))
    this.autosBtn = h(
      'button',
      { type: 'button', class: 'ch-foot-btn', title: 'A agenda e os eventos de todos os bots', onclick: () => ctx.openAutomations() },
      icon('spark', 16),
      'Automações',
    )
    this.connBtn = h(
      'button',
      { type: 'button', class: 'ch-foot-btn', title: 'Quais servidores MCP cada bot enxerga', onclick: () => ctx.openConnections() },
      icon('plug', 16),
      'Conexões',
    )
    const goTo = h(
      'button',
      { type: 'button', class: 'ch-goto', onclick: () => ctx.openPalette(), 'aria-keyshortcuts': 'Meta+K' },
      icon('search', 15),
      h('span', {}, 'Ir para…'),
      h('kbd', { class: 'ch-kbd' }, '⌘K'),
    )
    this.el = h(
      'aside',
      { class: 'ch-side', 'aria-label': 'Bots e canais' },
      h('div', { class: 'ch-side-head' }, h('div', { class: 'ch-side-brand' }, icon('message', 18), this.heading), phoneClose('Fechar o Chat', () => ctx.close())),
      h('div', { class: 'ch-goto-wrap' }, goTo),
      this.nav,
      h(
        'div',
        { class: 'ch-side-foot' },
        this.autosBtn,
        this.connBtn,
        h('button', { type: 'button', class: 'ch-foot-btn ch-new', onclick: () => ctx.newBot() }, icon('plus', 16), 'Novo bot'),
      ),
    )
  }

  render(): void {
    if (this.dragId) {
      this.dirty = true
      return
    }
    const on = this.ctx.screen()
    this.autosBtn.setAttribute('aria-current', String(on === 'automations'))
    this.connBtn.setAttribute('aria-current', String(on === 'connections'))
    const top = this.nav.scrollTop
    keepFocus(this.nav, () => this.draw())
    this.nav.scrollTop = top
    // roving tabindex: the current row (or the first item) is the one Tab reaches
    const items = [...this.nav.querySelectorAll<HTMLElement>('.ch-nav-item')]
    const current = items.findIndex((x) => x.getAttribute('aria-current') === 'true')
    const focused = items.findIndex((x) => x === document.activeElement)
    rove(items, focused >= 0 ? focused : Math.max(0, current))
  }

  /** Opens the floor's folder and brings it into view (the palette's "Andares"). */
  revealFloor(floor: string): void {
    this.setOpen(floor, true)
    const btn = this.nav.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(`floor:${floor}`)}"]`)
    btn?.scrollIntoView({ block: 'start' })
    btn?.focus({ preventScroll: true })
  }

  private setOpen(key: string, open: boolean): void {
    this.folders = { ...this.folders, [key]: open }
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(this.folders))
    this.render()
  }

  private draw(): void {
    const s = this.ctx.state
    const sections = withBots(floorSections(floorChoices(s), sortBots(chatStore.bots), channelStore.onFloor('all'), this.showHidden))
    const out: HTMLElement[] = [this.shortcuts()]
    if (chatStore.error && !chatStore.bots.length) out.push(h('p', { class: 'ch-group-empty err' }, chatStore.error))
    else if (!chatStore.loaded) out.push(h('p', { class: 'ch-group-empty' }, 'Carregando…'))
    else for (const sec of sections) out.push(this.folder(sec))
    this.nav.replaceChildren(...out)
  }

  // ---------- shortcuts ----------

  private shortcuts(): HTMLElement {
    const rows = threadRows(this.ctx.state)
    const counts = inboxCounts(rows)
    const unread = rows.reduce((n, r) => n + r.unread, 0)
    const on = this.ctx.inbox()
    return h(
      'div',
      { class: 'ch-shortcuts', role: 'list', 'aria-label': 'Atalhos' },
      SHORTCUTS.map((sc) => {
        const n = sc.filter === 'all' ? unread : counts[sc.filter]
        return h(
          'div',
          { role: 'listitem' },
          h(
            'button',
            {
              type: 'button',
              class: `ch-shortcut ch-nav-item sc-${sc.filter}`,
              'data-focus-key': `sc:${sc.filter}`,
              'aria-current': on === sc.filter ? 'true' : undefined,
              'aria-label': n ? `${sc.label}, ${n}` : sc.label,
              onclick: () => this.ctx.openInbox(sc.filter),
            },
            icon(sc.icon, 16),
            h('span', { class: 'ch-shortcut-label' }, sc.label),
            n ? h('span', { class: `ch-count c-${sc.filter}`, 'aria-hidden': 'true' }, badgeText(n)) : null,
          ),
        )
      }),
    )
  }

  // ---------- one floor ----------

  private folder(sec: FloorSection<Bot, Channel>): HTMLElement {
    const s = this.ctx.state
    const open = folderOpen(this.folders, sec.id, false)
    const unread = sec.bots.reduce((n, b) => n + (b.hidden ? 0 : chatStore.unread(b.id)), 0) + sec.channels.reduce((n, c) => n + channelStore.unread(c.id), 0)
    const states = sec.bots.filter((b) => !b.hidden).map((b) => botNow(s, b).state)
    const live = states.includes('waiting') ? 'waiting' : states.includes('working') ? 'working' : states.includes('failed') ? 'failed' : null
    const total = sec.bots.length + sec.channels.length
    const head = h(
      'div',
      { class: 'ch-folder-head' },
      h(
        'button',
        {
          type: 'button',
          class: 'ch-folder-btn ch-nav-item',
          'data-focus-key': `floor:${sec.id}`,
          'aria-expanded': String(open),
          'aria-label': `${sec.name}${unread ? `, ${unread} não lidas` : ''}`,
          onclick: () => this.setOpen(sec.id, !open),
        },
        h('span', { class: 'ch-chev', 'aria-hidden': 'true' }, icon('chevron', 14)),
        h('span', { class: 'ch-folder-icon', 'aria-hidden': 'true' }, icon('folder', 17)),
        h('span', { class: 'ch-folder-name' }, sec.name),
        live ? h('span', { class: `ch-folder-live l-${live}`, 'aria-hidden': 'true' }) : null,
        unread
          ? h('span', { class: 'ch-unread', 'aria-hidden': 'true' }, badgeText(unread))
          : !open && total
            ? h('span', { class: 'ch-folder-count', 'aria-hidden': 'true' }, String(total))
            : null,
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'ch-folder-add',
          tabindex: -1,
          title: `Criar no andar ${sec.name}`,
          'aria-label': `Criar no andar ${sec.name}`,
          'aria-haspopup': 'menu',
          onclick: (e: Event) => this.folderMenu(sec, e.currentTarget as HTMLElement),
        },
        icon('plus', 15),
      ),
    )
    head.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.folderMenu(sec, { x: e.clientX, y: e.clientY })
    })
    const body = open ? [this.sub(sec, 'bots'), this.sub(sec, 'channels')] : []
    return h(
      'section',
      {
        class: `ch-folder${open ? ' open' : ''}`,
        style: `--floor: ${floorTint(s, sec.id)}`,
        'aria-label': sec.name,
        'data-floor': sec.id,
      },
      head,
      open ? h('div', { class: 'ch-folder-body' }, ...body) : null,
    )
  }

  private folderMenu(sec: FloorSection<Bot, Channel>, at: HTMLElement | { x: number; y: number }): void {
    const hasBots = botsOnFloor(chatStore.bots, sec.id, true).length > 0
    const items: (MenuItem | 'sep')[] = [
      { label: 'Novo bot neste andar', icon: 'bot', run: () => this.ctx.newBot(sec.id) },
      hasBots
        ? { label: 'Novo canal neste andar', icon: 'message', run: () => this.ctx.newChannel(sec.id) }
        : { label: 'Novo canal neste andar', icon: 'message', hint: 'crie um bot antes', disabled: true },
      'sep',
      { label: 'Automações deste andar', icon: 'spark', run: () => this.ctx.openAutomations(sec.id) },
    ]
    showMenu(this.ctx.host, at, items, `Criar no andar ${sec.name}`)
  }

  /** "Bots" or "Canais" inside a floor: a folder of its own. */
  private sub(sec: FloorSection<Bot, Channel>, kind: 'bots' | 'channels'): HTMLElement {
    const key = `${sec.id}/${kind}`
    const list = kind === 'bots' ? sec.bots : sec.channels
    const open = folderOpen(this.folders, key, false)
    const label = kind === 'bots' ? 'Bots' : 'Canais'
    const rows: HTMLElement[] = []
    if (open) {
      const selected = this.ctx.selected()
      if (kind === 'bots') for (const b of sec.bots) rows.push(this.botRow(b, b.id === selected))
      else for (const c of sec.channels) rows.push(this.channelRow(c, c.id === selected))
      if (kind === 'bots' && sec.hidden)
        rows.push(
          h(
            'button',
            {
              type: 'button',
              class: 'ch-show-hidden',
              onclick: () => {
                this.showHidden = !this.showHidden
                this.render()
              },
            },
            this.showHidden ? 'Esconder os escondidos' : sec.hidden === 1 ? 'Mostrar 1 escondido' : `Mostrar ${sec.hidden} escondidos`,
          ),
        )
      if (kind === 'channels' && !list.length)
        rows.push(
          h(
            'p',
            { class: 'ch-folder-empty' },
            h('button', { type: 'button', class: 'ch-link', onclick: () => this.ctx.newChannel(sec.id) }, '＋ Canal'),
            ' junta bots do andar numa conversa.',
          ),
        )
    }
    return h(
      'div',
      { class: `ch-subfolder${open ? ' open' : ''}` },
      h(
        'button',
        {
          type: 'button',
          class: 'ch-sub-btn ch-nav-item',
          'data-focus-key': `sub:${key}`,
          'aria-expanded': String(open),
          onclick: () => this.setOpen(key, !open),
        },
        h('span', { class: 'ch-chev', 'aria-hidden': 'true' }, icon('chevron', 12)),
        h('span', {}, label),
        !open && list.length ? h('span', { class: 'ch-folder-count', 'aria-hidden': 'true' }, String(list.length)) : null,
      ),
      open ? h('div', { class: 'ch-rows', role: 'list', 'aria-label': `${label} de ${sec.name}` }, ...rows) : null,
    )
  }

  // ---------- rows ----------

  private botRow(b: Bot, on: boolean): HTMLElement {
    const s = this.ctx.state
    const now = botNow(s, b)
    const last = chatStore.last(b.id)
    const line = botStatusLine(b, now.agent, now.pending, nextAutomation(botAutomations(b.id, s.routines, chatStore.triggers)), Date.now(), last)
    const unread = chatStore.unread(b.id)
    // one line per bot; a second, in color, only when it needs a look (waiting, working, failed)
    const loud = line.tone === 'wait' || line.tone === 'work' || line.tone === 'fail'
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'ch-row-btn ch-nav-item',
        'data-focus-key': b.id,
        'aria-current': on ? 'true' : undefined,
        'aria-label': `${b.name}${unread ? `, ${unread} não lidas` : ''}. ${line.text}`,
        title: line.text,
        onclick: () => this.ctx.select(b.id),
      },
      botAvatar(b, now.state, 24),
      h(
        'span',
        { class: 'ch-row-main' },
        h(
          'span',
          { class: 'ch-row-top' },
          h('span', { class: 'ch-row-name' }, b.pinned ? h('span', { class: 'ch-pin', title: 'Fixado', 'aria-hidden': 'true' }, '•') : null, b.name),
          unread ? h('span', { class: 'ch-unread', 'aria-hidden': 'true' }, badgeText(unread)) : last ? h('span', { class: 'ch-row-time' }, listTime(last.t)) : null,
        ),
        loud ? h('span', { class: `ch-row-status tone-${line.tone}` }, line.text) : null,
      ),
    )
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.menu(b, { x: e.clientX, y: e.clientY })
    })
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault()
        this.menu(b, btn)
      }
    })
    const more = h(
      'button',
      {
        type: 'button',
        class: 'ch-row-more',
        tabindex: -1,
        title: 'Mais ações',
        'aria-label': `Mais ações de ${b.name}`,
        onclick: () => this.menu(b, more),
      },
      h('span', { 'aria-hidden': 'true' }, '⋯'),
    )
    const row = h(
      'div',
      {
        class: `ch-row${on ? ' on' : ''}${unread ? ' unread' : ''}${b.hidden ? ' is-hidden' : ''}`,
        role: 'listitem',
        draggable: 'true',
        'data-id': b.id,
      },
      btn,
      more,
    )
    this.dragHandlers(row, b)
    return row
  }

  private channelRow(c: Channel, on: boolean): HTMLElement {
    const unread = channelStore.unread(c.id)
    const last = channelStore.last(c.id)
    const line = last ? itemPreview(last) : c.topic || 'Sem mensagens ainda'
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'ch-row-btn ch-nav-item',
        'data-focus-key': c.id,
        'aria-current': on ? 'true' : undefined,
        'aria-label': `Canal ${c.name}${unread ? `, ${unread} não lidas` : ''}. ${line}`,
        title: line,
        onclick: () => this.ctx.select(c.id),
      },
      h('span', { class: 'ch-row-hash', 'aria-hidden': 'true' }, '#'),
      h(
        'span',
        { class: 'ch-row-main' },
        h(
          'span',
          { class: 'ch-row-top' },
          h('span', { class: 'ch-row-name' }, c.name),
          unread ? h('span', { class: 'ch-unread', 'aria-hidden': 'true' }, badgeText(unread)) : last ? h('span', { class: 'ch-row-time' }, listTime(last.t)) : null,
        ),
      ),
    )
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.channelMenu(c, { x: e.clientX, y: e.clientY })
    })
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault()
        this.channelMenu(c, btn)
      }
    })
    const more = h(
      'button',
      {
        type: 'button',
        class: 'ch-row-more',
        tabindex: -1,
        title: 'Mais ações',
        'aria-label': `Mais ações de #${c.name}`,
        onclick: () => this.channelMenu(c, more),
      },
      h('span', { 'aria-hidden': 'true' }, '⋯'),
    )
    return h('div', { class: `ch-row ch-row-channel${on ? ' on' : ''}${unread ? ' unread' : ''}`, role: 'listitem', 'data-id': c.id }, btn, more)
  }

  /** ← closes a folder (or goes up to it), → opens it: the tree keys. */
  private onTreeKey(e: KeyboardEvent): void {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.metaKey || e.ctrlKey) return
    const t = e.target as HTMLElement
    const folderBtn = t.closest<HTMLElement>('.ch-folder-btn, .ch-sub-btn')
    if (folderBtn) {
      const open = folderBtn.getAttribute('aria-expanded') === 'true'
      if ((e.key === 'ArrowRight') !== open) {
        e.preventDefault()
        e.stopPropagation()
        folderBtn.click()
      }
      return
    }
    if (e.key === 'ArrowLeft' && t.closest('.ch-row')) {
      e.preventDefault()
      e.stopPropagation()
      t.closest('.ch-subfolder')?.querySelector<HTMLElement>('.ch-sub-btn')?.focus()
    }
  }

  private channelMenu(c: Channel, at: HTMLElement | { x: number; y: number }): void {
    const items: (MenuItem | 'sep')[] = [
      { label: 'Editar canal', icon: 'edit', run: () => this.ctx.editChannel(c.id) },
      {
        label: 'Marcar como não lido',
        icon: 'inbox',
        run: () => void channelStore.markUnread(c.id).catch((err: unknown) => this.ctx.toast(chatError(err), 'err')),
      },
      'sep',
      isFloorChannel(c)
        ? { label: 'Apagar canal', icon: 'trash', hint: 'canal do andar', disabled: true }
        : {
            label: 'Apagar canal…',
            icon: 'trash',
            danger: true,
            run: () =>
              void deleteChannel(this.ctx, c).then((gone) => {
                if (gone) this.ctx.removed(c.id)
              }),
          },
    ]
    showMenu(this.ctx.host, at, items, `Ações de #${c.name}`)
  }

  // ---------- drag to reorder (inside a floor) ----------

  private dragHandlers(row: HTMLElement, b: Bot): void {
    row.addEventListener('dragstart', (e) => {
      this.dragId = b.id
      row.classList.add('dragging')
      e.dataTransfer?.setData('text/plain', b.name)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    })
    row.addEventListener('dragend', () => {
      this.dragId = null
      row.classList.remove('dragging')
      for (const r of this.nav.querySelectorAll('.drop-before, .drop-after')) r.classList.remove('drop-before', 'drop-after')
      if (this.dirty) {
        this.dirty = false
        this.render()
      }
    })
    row.addEventListener('dragover', (e) => {
      const dragged = chatStore.bot(this.dragId)
      if (!dragged || dragged.id === b.id || dragged.floor !== b.floor) return
      e.preventDefault()
      const r = row.getBoundingClientRect()
      const after = e.clientY > r.top + r.height / 2
      row.classList.toggle('drop-after', after)
      row.classList.toggle('drop-before', !after)
    })
    row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'))
    row.addEventListener('drop', (e) => {
      if (!this.dragId) return
      e.preventDefault()
      const after = row.classList.contains('drop-after')
      row.classList.remove('drop-before', 'drop-after')
      void this.reorder(this.dragId, b.id, after ? 'after' : 'before')
    })
  }

  private async reorder(dragId: string, targetId: string, place: 'before' | 'after'): Promise<void> {
    const sorted = sortBots(chatStore.bots)
    const changes = reorderBots(sorted, dragId, targetId, place)
    if (!changes.length) return
    // shown in the new order at once; the `bots` event confirms it
    for (const c of changes) {
      const bot = chatStore.bot(c.id)
      if (bot) bot.order = c.order
    }
    this.dragId = null
    this.render()
    try {
      await Promise.all(changes.map((c) => window.office.setBotFlags(c.id, { order: c.order })))
    } catch (err) {
      this.ctx.toast(chatError(err), 'err')
      void chatStore.reload()
    }
  }

  // ---------- context menu ----------

  private menu(b: Bot, at: HTMLElement | { x: number; y: number }): void {
    const flag = async (patch: { pinned?: boolean; hidden?: boolean }, done: string) => {
      try {
        await window.office.setBotFlags(b.id, patch)
        this.ctx.toast(done, 'ok')
        if (patch.hidden && !this.showHidden) this.ctx.removed(b.id)
      } catch (err) {
        this.ctx.toast(chatError(err), 'err')
      }
    }
    const items: (MenuItem | 'sep')[] = [
      {
        label: b.pinned ? 'Desafixar' : 'Fixar',
        icon: 'expand',
        run: () => void flag({ pinned: !b.pinned }, b.pinned ? `${b.name} saiu do topo.` : `${b.name} fica no topo.`),
      },
      {
        label: 'Marcar como não lido',
        icon: 'inbox',
        run: () =>
          void chatStore.markUnread(b.id).catch((err: unknown) => {
            this.ctx.toast(chatError(err), 'err')
          }),
      },
      {
        label: 'Duplicar',
        icon: 'copy',
        run: async () => {
          try {
            const copy = await window.office.duplicateBot(b.id)
            this.ctx.toast(`${copy.name} criado, sem conversa e com as automações pausadas.`, 'ok')
            this.ctx.select(copy.id)
          } catch (err) {
            this.ctx.toast(chatError(err), 'err')
          }
        },
      },
      {
        label: b.hidden ? 'Mostrar' : 'Esconder',
        icon: 'eye',
        run: () =>
          void flag(
            { hidden: !b.hidden },
            b.hidden ? `${b.name} voltou para a lista.` : `${b.name} saiu da lista. "Mostrar escondidos" traz de volta.`,
          ),
      },
      'sep',
      { label: 'Apagar…', icon: 'trash', danger: true, run: () => void this.remove(b) },
    ]
    showMenu(this.ctx.host, at, items, `Ações de ${b.name}`)
  }

  private async remove(b: Bot): Promise<void> {
    const inOffice = !!botAgent(this.ctx.state, b)
    const yes = await confirmDialog(this.ctx.root, {
      title: `Apagar ${b.name}?`,
      text: `O bot sai do Chat com a conversa, a memória e as automações dele. Não dá para desfazer.${inOffice ? '\n\nO agente dele está no escritório agora e vai ser dispensado.' : ''}`,
      confirm: 'Apagar',
      cancel: 'Cancelar',
      danger: true,
    })
    if (!yes) return
    try {
      await window.office.deleteBot(b.id)
      this.ctx.toast(`${b.name} foi apagado.`, 'ok')
      this.ctx.removed(b.id)
    } catch (err) {
      this.ctx.toast(chatError(err), 'err')
    }
  }
}
