import { helperActivity } from '@shared/describe'
import { allows } from '@shared/remote-calls'
import type { AgentSummary, LogEntry, RemoteLevel } from '@shared/types'
import type { State } from '../../state'
import { h, icon, timeAgo } from '../dom'
import { renderMarkdown } from '../markdown'
import { cleanError, confirmDialog, modal } from '../modals'
import { entryView } from '../panel/entries'
import { FEED_MAX } from '../panel/helpers'
import { portrait } from '../portrait'
import { requestCard, resultCard } from './cards'
import { farComposer } from './composer'

// The window of an agent on a paired computer. What it offers follows the level this computer has
// over there: only looking; reading and talking; or everything a player does with an agent of their own.

const STATUS = { starting: 'Chegando', working: 'Trabalhando', waiting: 'Esperando resposta', done: 'Terminou', idle: 'Livre', error: 'Com problema', stopped: 'Parado' } as const

/** Requests with their whole card at once; the others wait in line. */
const MAX_CARDS = 5

export interface FarAgentActions {
  goTo(id: string): void
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
}

/** The log as it happens. The window asks for it (office.farWatch); the other side sends it whole, then line by line. */
function liveFeed(state: State, id: string): { el: HTMLElement; off(): void } {
  const wait = h('div', { class: 'feed-loading' }, 'Buscando a conversa…')
  const el = h('div', { class: 'panel-feed far-feed', tabindex: 0, 'aria-label': 'Conversa do agente' }, wait)
  let stick = true
  el.addEventListener('scroll', () => (stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 30))
  const add = (e: LogEntry) => el.append(entryView(e))
  const off = state.onFarLog((news) => {
    if (news.agentId !== id) return
    if (news.full) {
      el.replaceChildren()
      stick = true
    } else wait.remove()
    news.entries.forEach(add)
    while (el.childElementCount > FEED_MAX) el.firstElementChild!.remove()
    if (!el.childElementCount) el.append(h('div', { class: 'entry entry-system' }, 'Ainda não há conversa.'))
    if (stick) el.scrollTop = el.scrollHeight
  })
  return { el, off }
}

export function openFarAgent(root: HTMLElement, state: State, id: string, actions: FarAgentActions): { focusInput(): void } | null {
  if (!state.person(id)) return null
  root.querySelector<HTMLElement & { leave?(): void }>('.backdrop-far')?.leave?.()
  const { toast } = actions
  const fail = (err: unknown) => toast(cleanError(err), 'err')

  const head = h('div', { class: 'far-head' })
  const now = h('div', { class: 'far-now' })
  const items = h('div', { class: 'far-items' })
  const talk = h('div', { class: 'far-talk' })
  const hint = h('p', { class: 'field-hint' })
  const tools = h('div', { class: 'far-tools' })
  const body = h('div', { class: 'far-card' }, head, now, items, talk, hint)

  let feed: ReturnType<typeof liveFeed> | null = null
  let composer: ReturnType<typeof farComposer> | null = null
  /** Cards stay as they are while their item does: an answer being typed is not lost to an update. */
  let cards = new Map<string, HTMLElement>()
  const drawn: Record<string, string> = {}
  /** Draws a part again only when what it shows changed. */
  const once = (part: string, key: unknown, draw: () => void) => {
    const k = JSON.stringify(key)
    if (drawn[part] === k) return
    drawn[part] = k
    draw()
  }

  const close = () => {
    off()
    feed?.off()
    if (feed) window.office.farWatch(null)
    el.remove()
  }

  /** Reading and writing open with the level, and close with it. */
  const setTalk = (reads: boolean, writes: boolean) => {
    if (reads && !feed) {
      feed = liveFeed(state, id)
      talk.prepend(feed.el)
      window.office.farWatch(id)
    } else if (!reads && feed) {
      feed.off()
      feed.el.remove()
      feed = null
      window.office.farWatch(null)
    }
    if (writes && !composer) {
      composer = farComposer({ toast, send: (text, files) => window.office.farCall('send', { agentId: id, text, ...(files.length ? { files } : {}) }).then(() => undefined) })
      talk.append(composer.el)
    } else if (!writes && composer && !composer.holds()) {
      composer.el.remove()
      composer = null
    }
    el.classList.toggle('far-wide', reads)
  }

  const order = (method: 'interrupt' | 'compact' | 'clear', done: string) => void window.office.farCall(method, { agentId: id }).then(() => toast(done, 'ok'), fail)
  const clear = async (a: AgentSummary) => {
    if (await confirmDialog(root, { title: `Limpar a conversa de ${a.name}?`, text: 'Ele esquece o que conversaram e começa do zero. Os arquivos ficam como estão.', confirm: 'Limpar', cancel: 'Manter', danger: true })) order('clear', `${a.name} começou uma conversa nova.`)
  }
  const fire = async (a: AgentSummary, where: string) => {
    const text = `A sessão dele em ${where} é encerrada.${a.worktree ? ' Se a cópia isolada tiver algo que se perderia, ela fica lá.' : ''}`
    if (!(await confirmDialog(root, { title: `Dispensar ${a.name}?`, text, confirm: 'Dispensar', cancel: 'Manter', danger: true }))) return
    try {
      const { note } = await window.office.farCall('fire', { agentId: id })
      toast(`${a.name} saiu do escritório em ${where}.${note ? ` ${note}` : ''}`, 'ok')
    } catch (err) {
      fail(err)
    }
  }

  /** The agent is out of sight and something here was not sent: the window stays, only to be read and copied. */
  const hold = (why: string) => {
    if (drawn.held === why) return
    drawn.held = why
    items.inert = true
    composer?.block(why)
    for (const b of tools.querySelectorAll('button')) b.disabled = true
  }
  const typed = () => composer?.holds() || [...items.querySelectorAll('input')].some((x) => x.value.trim())

  let level: RemoteLevel = 'view'
  let where = ''
  const render = () => {
    const a = state.person(id)
    const peer = state.peerOf(id)
    // It left, its floor is hidden now or the connection fell: nothing true left to show.
    if (!a || !peer) return typed() ? hold(`${where} saiu do ar ou este agente saiu de lá. O que você digitou fica aqui.`) : close()
    where = peer.name
    if (drawn.held) {
      delete drawn.held
      delete drawn.tools
      items.inert = false
    }
    // A dropped line may come back in a moment: the window waits as it was, and sends nothing.
    if (peer.online) level = state.paired.level(peer.id)
    const listens = state.paired.listens(id)
    const terminal = a.source === 'terminal'
    const commands = listens && allows(level, 'command')
    const talks = listens && !terminal && allows(level, 'talk')
    const { requests, results } = state.farItems(id)
    const floor = state.floors[state.floorOf(a) - 1]

    once('head', [a.look, a.name, a.status, peer, requests.length, floor?.name], () =>
      head.replaceChildren(
        portrait(a.look, 48),
        h(
          'div',
          { class: 'far-who' },
          h('div', { class: 'far-name' }, h('span', { class: `dot dot-${a.status}` }), a.name, h('span', { class: 'chip chip-peer', style: `--peer:${peer.color}` }, peer.name)),
          h('div', { class: 'far-line' }, [requests.length ? STATUS.waiting : STATUS[a.status], floor?.name].filter(Boolean).join(' · ')),
        ),
      ),
    )

    const helpers = a.subagents ?? []
    const silent = requests.filter((r) => !r.ask || !commands)
    once('now', [silent, requests.length, a.activity, helpers], () =>
      now.replaceChildren(
        ...(requests.length ? [] : [h('p', { class: 'far-activity' }, a.activity || 'Sem atividade agora.')]),
        ...(silent.length
          ? [h('div', { class: 'far-block far-wait' }, h('b', {}, silent.length === 1 ? 'Espera uma resposta' : `Espera ${silent.length} respostas`), h('ul', {}, ...silent.map((r) => h('li', {}, r.title, h('small', {}, ` ${timeAgo(r.createdAt)}`)))), h('small', {}, `Responda em ${peer.name}.`))]
          : []),
        ...(helpers.length ? [h('div', { class: 'far-block' }, h('b', {}, helpers.length === 1 ? '1 ajudante' : `${helpers.length} ajudantes`), h('ul', {}, ...helpers.slice(0, 8).map((s) => h('li', {}, s.description, h('small', {}, ` ${helperActivity(s)}`)))))] : []),
      ),
    )

    const acts = { toast, where: peer.name }
    const last = results.at(-1)
    const live = new Map<string, () => HTMLElement>()
    const asks = commands ? requests.filter((r) => r.ask) : []
    for (const r of asks.slice(0, MAX_CARDS)) live.set(r.id, () => requestCard(r, acts))
    if (asks.length > MAX_CARDS) live.set(`mais ${asks.length}`, () => h('p', { class: 'field-hint' }, `Mais ${asks.length - MAX_CARDS} na fila: aparecem quando você responder a estes.`))
    if (last) {
      const may = { ack: listens && allows(level, 'talk'), command: commands }
      live.set(JSON.stringify([last.id, last.changes, may]), () => (may.ack ? resultCard(last, acts, may) : h('div', { class: `far-block${last.isError ? ' far-error' : ''}` }, h('b', {}, last.isError ? 'Deu problema' : 'Último resultado'), h('div', { class: 'far-result' }, renderMarkdown(last.text)))))
    }
    once('items', [...live.keys()], () => {
      cards = new Map([...live].map(([key, make]) => [key, cards.get(key) ?? make()]))
      for (const c of [...items.children]) if (![...cards.values()].includes(c as HTMLElement)) c.remove()
      for (const c of cards.values()) if (!c.parentElement) items.append(c)
      // The next card slides under the pointer: a second click must not answer it too.
      items.inert = true
      setTimeout(() => (items.inert = false), 400)
    })

    setTalk(allows(level, 'talk') && !a.bot, talks)
    composer?.block(!peer.online ? `${peer.name} está fora do ar. O que você digitou fica aqui.` : talks ? null : `Daqui não dá mais para falar com ${a.name}. Copie o que digitou, se precisar.`)

    const busy = a.status === 'working' || a.status === 'starting'
    once('tools', [commands, talks, busy, peer.online, a.name, !!a.worktree, terminal], () => {
      const tool = (label: string, glyph: string, title: string, onclick: () => void, cls = '', can = true) => h('button', { class: `btn ${cls}`, type: 'button', title, disabled: !peer.online || !can, onclick }, icon(glyph, 14), label)
      tools.replaceChildren(
        ...(talks && busy ? [tool('Parar', 'stop', 'Interrompe o que ele está fazendo agora', () => order('interrupt', `${a.name} parou.`), 'btn-danger-soft')] : []),
        ...(commands && !terminal
          ? [
              tool('Compactar', 'compact', busy ? 'Espere ele terminar para resumir a conversa' : 'Resume a conversa para liberar memória', () => order('compact', `${a.name} está resumindo a conversa.`), '', !busy),
              tool('Limpar', 'reset', 'Começa uma conversa nova', () => void clear(a)),
              tool('Dispensar', 'trash', 'Encerra a sessão dele', () => void fire(a, peer.name), 'btn-danger-soft'),
            ]
          : []),
      )
    })

    const why = a.bot
      ? `Este é um bot do Chat: fale com ele em ${peer.name}.`
      : !listens
        ? `Este agente roda sem pedir nada, então só aceita ordens em ${peer.name}.`
        : terminal && allows(level, 'talk')
          ? `Sessão do terminal: responda no terminal de ${peer.name}.`
          : !allows(level, 'talk')
            ? `Você está só vendo. Para conversar ou comandar daqui, abra Configurações → Computadores em ${peer.name} e aumente o que este computador pode fazer.`
            : ''
    once('hint', why, () => {
      hint.replaceChildren(...(why ? [icon('eye', 14), ` ${why}`] : []))
      hint.classList.toggle('hidden', !why)
    })
  }

  const el = modal(
    'Agente em outro computador',
    [body],
    [tools, h('div', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: () => (close(), actions.goTo(id)) }, icon('eye', 14), 'Ver no mapa'), h('button', { class: 'btn btn-primary', type: 'button', onclick: () => close() }, 'Fechar')],
    () => close(),
  ) as HTMLDivElement & { leave?(): void }
  el.classList.add('backdrop-far')
  el.leave = close
  const off = state.onChange(render)
  root.append(el)
  render()
  return { focusInput: () => composer?.input.focus() }
}
