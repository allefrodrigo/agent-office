import {
  appsLabel,
  automationCounts,
  botAutomations,
  botSpending,
  listTime,
  memorySizeLabel,
  nextAutomation,
  runSummary,
  triggerLabel,
  usd,
} from '@shared/bots-view'
import { countdown, formatWhen } from '@shared/schedule'
import { BOT_RUN_STATUS_LABEL, type Bot, type BotSpend } from '@shared/types'
import { keepFocus } from '../a11y'
import { h, icon } from '../dom'
import { modelLabel } from '../panel/helpers'
import { botAvatar } from './avatar'
import { chatStore } from './store'
import { botNow, chatError, floorChip, type ChatCtx } from './util'

// O resumo do bot, na terceira coluna: agenda, próxima rodada, modelo, conexões, gasto de hoje,
// memória e a última rodada, com "Rodar agora", "Pausar automações" e "Editar perfil" (o perfil
// completo, com o formulário, abre no mesmo lugar). Docs: chat-de-bots.md ("Layout").

export interface InspectorCtx extends ChatCtx {
  runNow(): void
  /** Opens the full profile (the form) in this column. */
  editProfile(): void
  /** Scrolls the thread to a run. */
  reveal(itemId: string): void
  close(): void
}

/** Spend and memory are read from the main process at most this often per bot. */
const READ_MS = 60_000

export class BotInspector {
  readonly el: HTMLElement
  private body: HTMLDivElement
  private spend = new Map<string, { at: number; value: BotSpend | null }>()
  private memory = new Map<string, { at: number; text: string | null }>()
  private busy = false

  constructor(private ctx: InspectorCtx) {
    this.body = h('div', { class: 'ch-insp-body' })
    this.el = h('aside', { class: 'ch-inspector', id: 'ch-inspector', 'aria-label': 'Resumo do bot', hidden: true }, this.body)
  }

  show(bot: Bot | undefined): void {
    if (!bot) {
      this.body.replaceChildren()
      return
    }
    this.load(bot)
    keepFocus(this.body, () => this.draw(bot))
  }

  private load(bot: Bot): void {
    const now = Date.now()
    const s = this.spend.get(bot.id)
    if (!s || now - s.at > READ_MS) {
      this.spend.set(bot.id, { at: now, value: s?.value ?? null })
      window.office.botSpend(bot.id).then(
        (value) => {
          this.spend.set(bot.id, { at: Date.now(), value })
          this.redraw(bot.id)
        },
        () => undefined,
      )
    }
    const m = this.memory.get(bot.id)
    if (!m || now - m.at > READ_MS) {
      this.memory.set(bot.id, { at: now, text: m?.text ?? null })
      window.office.botMemory(bot.id).then(
        (text) => {
          this.memory.set(bot.id, { at: Date.now(), text })
          this.redraw(bot.id)
        },
        () => undefined,
      )
    }
  }

  private redraw(botId: string): void {
    const bot = chatStore.bot(botId)
    if (bot && !this.el.hidden && this.body.dataset.bot === botId) keepFocus(this.body, () => this.draw(bot))
  }

  private draw(bot: Bot): void {
    const state = this.ctx.state
    const live = botNow(state, bot)
    const autos = botAutomations(bot.id, state.routines, chatStore.triggers)
    const counts = automationCounts(bot.id, state.routines, chatStore.triggers)
    const next = nextAutomation(autos)
    const schedules = autos.filter((a) => a.nextAt !== null).map((a) => a.label)
    const events = autos.length - schedules.length

    const agenda = [
      ...schedules,
      events ? (events === 1 ? '1 evento' : `${events} eventos`) : '',
      counts.paused ? (counts.paused === 1 ? '1 pausada' : `${counts.paused} pausadas`) : '',
    ].filter(Boolean)
    const nextText = next?.nextAt ? countdown(next.nextAt) : next ? `quando: ${next.label}` : 'nenhuma'
    const spent = this.spend.get(bot.id)?.value?.today ?? botSpending(bot.runs).today
    const cap = bot.dailyBudgetUsd ? ` de ${usd(bot.dailyBudgetUsd)}` : ''
    const mem = this.memory.get(bot.id)?.text
    const run = bot.runs[0]

    const facts: [string, string, string, string?][] = [
      ['calendar', 'Agenda', agenda.join(' · ') || 'Nenhuma'],
      ['clock', 'Próxima rodada', nextText, next?.nextAt ? formatWhen(next.nextAt) : undefined],
      ['cpu', 'Modelo', bot.model ? modelLabel(bot.model) : 'Padrão do app'],
      ['plug', 'Conexões', appsLabel(bot.apps)],
      ['coin', 'Gasto hoje', `${usd(spent) || 'US$ 0,00'}${cap}`],
      ['database', 'Memória', mem == null ? '…' : mem.trim() ? memorySizeLabel(mem) : 'vazia'],
    ]

    const pause = counts.active
      ? h('button', { type: 'button', class: 'btn ch-insp-btn', onclick: () => void this.setAutomations(bot, false) }, icon('pause', 15), 'Pausar automações')
      : counts.paused
        ? h('button', { type: 'button', class: 'btn ch-insp-btn', onclick: () => void this.setAutomations(bot, true) }, icon('play', 15), 'Retomar automações')
        : h('button', { type: 'button', class: 'btn ch-insp-btn', disabled: true, title: 'Este bot não tem automações' }, icon('pause', 15), 'Pausar automações')

    this.body.dataset.bot = bot.id
    this.body.replaceChildren(
      h(
        'div',
        { class: 'ch-insp-head' },
        botAvatar(bot, live.state, 64),
        h(
          'button',
          { type: 'button', class: 'ch-icon-btn', title: 'Fechar o painel', 'aria-label': 'Fechar o painel do bot', onclick: () => this.ctx.close() },
          icon('x', 17),
        ),
      ),
      h('h2', { class: 'ch-insp-name' }, bot.name),
      bot.tagline ? h('p', { class: 'ch-insp-tagline' }, bot.tagline) : '',
      h('div', { class: 'ch-insp-chips' }, floorChip(state, bot.floor)),
      h(
        'dl',
        { class: 'ch-insp-facts' },
        facts.map(([ic, label, value, title]) =>
          h(
            'div',
            { class: 'ch-insp-fact' },
            h('dt', {}, icon(ic, 16), label),
            h('dd', { title: title ?? value }, value),
          ),
        ),
      ),
      run
        ? h(
            'button',
            {
              type: 'button',
              class: `ch-insp-run s-${run.status}`,
              'data-focus-key': 'last-run',
              title: 'Ver a rodada no fio',
              onclick: () => this.ctx.reveal(run.itemId),
            },
            h('span', { class: 'ch-run-dot', 'aria-hidden': 'true' }),
            h(
              'span',
              {},
              h('b', {}, `Última rodada · ${listTime(run.endedAt ?? run.startedAt)}`),
              h('small', {}, [triggerLabel(run.trigger), BOT_RUN_STATUS_LABEL[run.status], runSummary(run)].filter(Boolean).join(' · ')),
            ),
          )
        : h('p', { class: 'ch-field-hint' }, 'Ainda não rodou.'),
      h(
        'div',
        { class: 'ch-insp-actions' },
        h(
          'button',
          { type: 'button', class: 'btn ch-btn-accent ch-insp-btn', 'data-focus-key': 'run', disabled: live.state === 'working', onclick: () => this.ctx.runNow() },
          icon('play', 15),
          live.state === 'working' ? 'Rodando…' : 'Rodar agora',
        ),
        pause,
        h(
          'button',
          { type: 'button', class: 'btn ch-btn-quiet ch-insp-btn', 'data-focus-key': 'edit', onclick: () => this.ctx.editProfile() },
          icon('edit', 15),
          'Editar perfil',
        ),
      ),
    )
  }

  private async setAutomations(bot: Bot, enabled: boolean): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await window.office.setBotAutomationsEnabled(bot.id, enabled)
      this.ctx.toast(
        enabled ? `As automações de ${bot.name} voltaram a rodar.` : `As automações de ${bot.name} estão pausadas. Mensagens e Rodar agora continuam.`,
        'ok',
      )
    } catch (err) {
      this.ctx.toast(chatError(err), 'err')
    } finally {
      this.busy = false
    }
  }
}
