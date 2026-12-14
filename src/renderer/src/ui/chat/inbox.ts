import { badgeText, botAutomations, itemPreview, listTime, nextAutomation, runSummary, triggerLabel } from '@shared/bots-view'
import {
  INBOX_FILTER_LABEL,
  INBOX_FILTERS,
  inboxCounts,
  inboxMatches,
  sortInbox,
  type InboxFilter,
  type InboxRow,
} from '@shared/chat-nav'
import { countdown } from '@shared/schedule'
import { BOT_RUN_STATUS_LABEL, type ThreadItem } from '@shared/types'
import type { State } from '../../state'
import { keepFocus } from '../a11y'
import { h, icon } from '../dom'
import { renderMarkdown } from '../markdown'
import { botAvatar } from './avatar'
import { channelStore } from './channels/store'
import { chatStore } from './store'
import { botNow, floorChip, floorName, floorTint, type ChatCtx } from './util'

// Novidades: a caixa de entrada de todos os andares. Um cartão por bot (e por canal) com o que ele
// disse por último, a última rodada e se espera você. Abas filtram (não lidas, esperando você,
// rodando agora, com erro) e as fichas de andar recortam. Nada aqui supõe o tipo de relatório:
// o texto do bot aparece como ele escreveu. Docs: chat-de-bots.md ("Layout").

/** Report text shown per card; the rest is one click away, in the thread. */
const REPORT_CHARS = 1_400
/** Items read per thread to find the last thing a bot said. */
const LOOKBACK = 40

/** Every thread (bots not hidden, channels) as the inbox and the sidebar's shortcuts count them. */
export function threadRows(state: State): InboxRow[] {
  const rows: InboxRow[] = []
  for (const b of chatStore.bots) {
    if (b.hidden) continue
    const run = b.runs[0]
    const t = Math.max(chatStore.last(b.id)?.t ?? 0, run ? (run.endedAt ?? run.startedAt) : 0)
    rows.push({ id: b.id, kind: 'bot', floor: b.floor, t, state: botNow(state, b).state, unread: chatStore.unread(b.id) })
  }
  for (const c of channelStore.channels) {
    rows.push({
      id: c.id,
      kind: 'channel',
      floor: c.floor,
      t: channelStore.last(c.id)?.t ?? c.createdAt,
      state: 'idle',
      unread: channelStore.unread(c.id),
    })
  }
  return rows
}

const EMPTY: Record<InboxFilter, string> = {
  all: 'Nenhum bot ainda. "＋ Novo bot" cria o primeiro.',
  unread: 'Tudo lido. O que os bots disserem de novo aparece aqui.',
  waiting: 'Nenhum bot esperando você.',
  running: 'Nenhum bot rodando agora.',
  failed: 'Nenhuma rodada com erro: a última de cada bot deu certo.',
}

export interface InboxCtx extends ChatCtx {
  /** Opens a bot's or a channel's thread. */
  open(threadId: string): void
  /** The tab changed (the sidebar's shortcut follows). */
  filtered(filter: InboxFilter): void
}

export class InboxView {
  readonly el: HTMLElement
  private filter: InboxFilter = 'all'
  private floor = 'all'
  private bar: HTMLDivElement
  private list: HTMLDivElement
  /** The last thing each thread's bots said, read once from the thread (Bot.last is cut at 160). */
  private said = new Map<string, ThreadItem | null>()
  private loading = new Set<string>()
  private frame = 0

  constructor(private ctx: InboxCtx) {
    this.bar = h('div', { class: 'ch-inbox-bar' })
    this.list = h('div', { class: 'ch-inbox-list', role: 'list', 'aria-label': 'Novidades dos bots' })
    this.el = h('div', { class: 'ch-inbox' }, this.bar, this.list)
  }

  get current(): InboxFilter {
    return this.filter
  }

  show(filter: InboxFilter): void {
    this.filter = filter
    this.render()
  }

  focus(): void {
    this.bar.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }

  /** The bots, the channels, the agents changed. */
  refresh(): void {
    if (this.el.isConnected) this.render()
  }

  /** A thread got an item: the card shows the new text without reading the thread again. */
  itemArrived(threadId: string, item: ThreadItem): void {
    if (item.kind === 'bot') this.said.set(threadId, item)
  }

  private render(): void {
    const state = this.ctx.state
    const rows = threadRows(state)
    const floors = [...new Set(rows.map((r) => r.floor))]
    if (this.floor !== 'all' && !floors.includes(this.floor)) this.floor = 'all'
    const onFloor = this.floor === 'all' ? rows : rows.filter((r) => r.floor === this.floor)
    const counts = inboxCounts(onFloor)
    const shown = sortInbox(onFloor.filter((r) => inboxMatches(r, this.filter)))
    keepFocus(this.bar, () => this.drawBar(counts, floors))
    keepFocus(this.list, () =>
      this.list.replaceChildren(
        ...(shown.length
          ? shown.map((r) => this.card(r))
          : [h('p', { class: 'ch-inbox-empty' }, chatStore.loaded ? EMPTY[this.filter] : 'Carregando…')]),
      ),
    )
    this.loadSaid(shown)
  }

  private drawBar(counts: Record<InboxFilter, number>, floors: string[]): void {
    const tabs = h(
      'div',
      { class: 'ch-inbox-tabs', role: 'group', 'aria-label': 'Filtrar as novidades' },
      INBOX_FILTERS.map((f) => {
        const n = counts[f]
        return h(
          'button',
          {
            type: 'button',
            class: `ch-inbox-tab tab-${f}`,
            'data-focus-key': `tab:${f}`,
            'aria-pressed': String(f === this.filter),
            onclick: () => {
              this.filter = f
              this.ctx.filtered(f)
              this.render()
            },
          },
          INBOX_FILTER_LABEL[f],
          f !== 'all' && n ? h('span', { class: 'ch-inbox-count' }, badgeText(n)) : null,
        )
      }),
    )
    const chips =
      floors.length > 1
        ? h(
            'div',
            { class: 'ch-inbox-floors', role: 'group', 'aria-label': 'Andar' },
            h(
              'button',
              {
                type: 'button',
                class: 'ch-inbox-floor',
                'data-focus-key': 'floor:all',
                'aria-pressed': String(this.floor === 'all'),
                onclick: () => this.setFloor('all'),
              },
              'Todos os andares',
            ),
            floors.map((f) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'ch-inbox-floor',
                  style: `--floor: ${floorTint(this.ctx.state, f)}`,
                  'data-focus-key': `floor:${f}`,
                  'aria-pressed': String(this.floor === f),
                  onclick: () => this.setFloor(f),
                },
                h('span', { class: 'ch-floor-dot', 'aria-hidden': 'true' }),
                floorName(this.ctx.state, f),
              ),
            ),
          )
        : null
    const readAll = counts.unread
      ? h(
          'button',
          { type: 'button', class: 'btn btn-small ch-btn-quiet', 'data-focus-key': 'read-all', onclick: () => this.readAll() },
          icon('check', 14),
          'Marcar tudo como lido',
        )
      : null
    this.bar.replaceChildren(h('div', { class: 'ch-inbox-bar-row' }, tabs, readAll), chips ?? '')
  }

  private setFloor(f: string): void {
    this.floor = f
    this.render()
  }

  private readAll(): void {
    for (const r of threadRows(this.ctx.state)) {
      if (!r.unread || (this.floor !== 'all' && r.floor !== this.floor)) continue
      if (r.kind === 'bot') chatStore.markRead(r.id)
      else channelStore.markRead(r.id)
    }
  }

  // ---------- one card ----------

  private card(row: InboxRow): HTMLElement {
    const state = this.ctx.state
    const bot = row.kind === 'bot' ? chatStore.bot(row.id) : undefined
    const channel = bot ? undefined : channelStore.channel(row.id)
    const name = bot?.name ?? `#${channel?.name ?? 'canal'}`
    const now = bot ? botNow(state, bot) : undefined
    const said = this.said.get(row.id) ?? undefined
    const last = bot ? chatStore.last(row.id) : channelStore.last(row.id)

    const chips: HTMLElement[] = [floorChip(state, row.floor)]
    if (row.state === 'waiting') chips.push(h('span', { class: 'ch-state-chip tone-wait' }, 'Esperando você'))
    else if (row.state === 'working') chips.push(h('span', { class: 'ch-state-chip tone-work' }, 'Trabalhando'))
    else if (row.state === 'failed') chips.push(h('span', { class: 'ch-state-chip tone-fail' }, 'Falhou'))

    // what it said: the whole report (markdown, cut), or the line the list carries while it loads
    let body: HTMLElement
    if (row.state === 'waiting' && now?.pending[0]) {
      body = h('p', { class: 'ch-inbox-ask tone-wait' }, `Pede: ${now.pending[0].title}`)
    } else if (said?.kind === 'bot') {
      const who = channel ? `${chatStore.bot(said.botId)?.name ?? 'Bot'}: ` : ''
      const text = said.text.length > REPORT_CHARS ? `${said.text.slice(0, REPORT_CHARS)}…` : said.text
      body = h('div', { class: 'ch-inbox-report' }, who ? h('b', {}, who) : null, renderMarkdown(text))
    } else if (last) {
      body = h('p', { class: 'ch-inbox-line' }, itemPreview(last))
    } else {
      body = h('p', { class: 'ch-inbox-line dim' }, channel?.topic || bot?.tagline || 'Nada por aqui ainda.')
    }

    // the last run and the next one: what every bot has, whatever it reports
    const foot: (HTMLElement | string)[] = []
    const run = bot?.runs[0]
    if (run) {
      const bits = [triggerLabel(run.trigger), BOT_RUN_STATUS_LABEL[run.status]]
      const sum = runSummary(run)
      if (sum) bits.push(sum)
      foot.push(h('span', { class: `ch-inbox-run s-${run.status}` }, h('span', { class: 'ch-run-dot', 'aria-hidden': 'true' }), bits.join(' · ')))
    }
    if (bot) {
      const next = nextAutomation(botAutomations(bot.id, state.routines, chatStore.triggers))
      if (next?.nextAt) foot.push(h('span', { class: 'ch-inbox-next' }, icon('clock', 13), `Próxima ${countdown(next.nextAt)}`))
    }

    const open = h(
      'button',
      {
        type: 'button',
        class: 'ch-inbox-open',
        'data-focus-key': row.id,
        'aria-label': `Abrir ${name}${row.unread ? `, ${row.unread} não lidas` : ''}`,
        onclick: () => this.ctx.open(row.id),
      },
      name,
    )
    return h(
      'article',
      {
        class: `ch-inbox-card${row.unread ? ' unread' : ''} st-${row.state}`,
        role: 'listitem',
        style: `--floor: ${floorTint(state, row.floor)}`,
      },
      bot
        ? botAvatar(bot, row.state, 42)
        : h('span', { class: 'ch-inbox-hash', 'aria-hidden': 'true' }, '#'),
      h(
        'div',
        { class: 'ch-inbox-main' },
        h(
          'div',
          { class: 'ch-inbox-top' },
          h('h3', { class: 'ch-inbox-name' }, open),
          ...chips,
          h('span', { class: 'ch-inbox-time' }, row.t ? listTime(row.t) : ''),
          row.unread ? h('span', { class: 'ch-unread', 'aria-hidden': 'true' }, badgeText(row.unread)) : null,
        ),
        body,
        foot.length ? h('div', { class: 'ch-inbox-foot' }, ...foot) : null,
      ),
    )
  }

  /** Reads, once per thread on screen, the last thing a bot said in it. */
  private loadSaid(rows: readonly InboxRow[]): void {
    for (const r of rows) {
      if (this.said.has(r.id) || this.loading.has(r.id)) continue
      this.loading.add(r.id)
      window.office
        .botThread(r.id, { limit: LOOKBACK })
        .then(
          (page) => {
            const items = page.items
            let found: ThreadItem | null = null
            for (let i = items.length - 1; i >= 0; i--)
              if (items[i].kind === 'bot') {
                found = items[i]
                break
              }
            if (!this.said.has(r.id)) this.said.set(r.id, found)
          },
          // the card keeps the list's short line; the thread shows the error when opened
          () => this.said.set(r.id, null),
        )
        .finally(() => {
          this.loading.delete(r.id)
          if (this.frame) return
          this.frame = requestAnimationFrame(() => {
            this.frame = 0
            this.refresh()
          })
        })
    }
  }
}
