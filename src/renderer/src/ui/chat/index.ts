import './chat.css'
import { botsOnFloor, snippet, sortBots, threadMarkdown } from '@shared/bots-view'
import type { InboxFilter } from '@shared/chat-nav'
import { exportFileName } from '@shared/export-md'
import { BOT_LIMITS, type Bot, type Channel, type ThreadItem } from '@shared/types'
import type { State } from '../../state'
import { announce, modalA11y } from '../a11y'
import { h } from '../dom'
import { saveMarkdown } from '../export'
import { confirmDialog, modal } from '../modals'
import { OPEN_AGENT_EVENT, openAgentPanel } from '../meetings/office'
import { entryView } from '../panel/entries'
import { onPhone } from '../phone'
import { AutomationsView, type AutomationTarget } from './automations'
import { channelForm, deleteChannel } from './channels/form'
import { ChannelHeader } from './channels/header'
import { channelStore } from './channels/store'
import { ConnectionsView } from './connections'
import { ChatHeader, type HeaderScreen } from './header'
import { InboxView } from './inbox'
import { BotInspector } from './inspector'
import { closeMenu } from './menu'
import { botForm, botGallery } from './new-bot'
import { OPEN_CHAT_EVENT, type OpenChatDetail } from './open'
import { CommandPalette } from './palette'
import { ProfilePanel } from './profile'
import { RunsStrip } from './runs'
import { ChatSidebar } from './sidebar'
import { chatStore } from './store'
import { Composer } from './composer'
import { ThreadView } from './thread'
import { botAgent, chatError, floorName, type Toast } from './util'

export { openChat, OPEN_CHAT_EVENT } from './open'
export { chatStore } from './store'

// Chat dos bots (CB-08 a CB-10, canais no CB-20, navegação nova na beta.15): tela cheia no molde
// da sala de reunião. À esquerda os andares como pastas, com os bots e os canais de cada um; no
// centro o fio (com a faixa das últimas rodadas) ou a caixa de Novidades de todos os andares; à
// direita (ⓘ) o resumo do bot, que abre o perfil completo. ⌘K abre "Ir para…". Esc fecha; abre no
// último fio visto. Docs: docs/prd/chat-de-bots.md ("Experiência", "Layout", "Canais").

/** localStorage: the last thread seen, where the Chat opens. */
const LAST_KEY = 'agent-office:chat-last'
/** localStorage: 'off' when the right column (the bot's summary) was closed; open by default. */
const SIDE_KEY = 'agent-office:chat-side'
/** LAST_KEY's value when Novidades was the last thing seen. */
const INBOX_ID = 'novidades'
/** Reading marks the thread read after this long at the bottom. */
const READ_MS = 700
/** "Ver o log completo" shows the newest entries. */
const LOG_MAX = 400

interface Screen {
  select(id: string, itemId?: string): void
  close(): void
  /** The agent of the bot whose thread is on screen; null on the gallery, the form or an error. */
  agentId(): string | null
}

let screen: Screen | null = null

/** The Chat is on screen (for who decides whether a key is its own). */
export function chatScreenOpen(): boolean {
  return screen !== null
}

/**
 * The Chat shows this agent's thread: its requests appear there only, so the office does not
 * open the card nor tell that the agent is walking over (spec, "No escritório").
 */
export function chatShowsAgent(agentId: string): boolean {
  return screen?.agentId() === agentId
}

export interface ChatOptions {
  toast: Toast
  /** The floor on screen in the office ('terreo' or ProjectFloor.id). */
  currentFloor(): string
}

/**
 * Wires the Chat to the app, once at boot: the store starts (the "Chat" button counts unread
 * with the screen closed) and OPEN_CHAT_EVENT opens the screen (key C, the button, bot:open).
 */
export function mountChat(root: HTMLElement, state: State, opts: ChatOptions): void {
  void chatStore.start()
  window.addEventListener(OPEN_CHAT_EVENT, (e) => {
    const { threadId } = (e as CustomEvent<OpenChatDetail>).detail ?? {}
    openChatScreen(root, state, opts, typeof threadId === 'string' && threadId ? threadId : undefined)
  })
  // "Ver no escritório" opens the agent's panel under the Chat: close the Chat so it shows.
  window.addEventListener(OPEN_AGENT_EVENT, () => screen?.close())
}

type Mode = 'thread' | 'gallery' | 'form' | 'inbox' | 'error' | 'automations' | 'connections'
/** The right column: off, the bot's summary, or its full profile (the form). */
type Side = 'off' | 'inspector' | 'profile'

function openChatScreen(root: HTMLElement, state: State, opts: ChatOptions, threadId?: string): void {
  if (screen) {
    if (threadId) screen.select(threadId)
    return
  }
  const toast = opts.toast
  let floor = opts.currentFloor()
  let selected: string | null = null
  let mode: Mode = 'thread'
  // on a phone the summary would cover the thread: it opens from ⓘ
  let side: Side = onPhone() || localStorage.getItem(SIDE_KEY) === 'off' ? 'off' : 'inspector'
  let closed = false
  let readTimer = 0
  let frame = 0

  // selected is a Bot.id or a Channel.id (ids never collide: channels are "canal-…" or "andar-…")
  const bot = (): Bot | undefined => chatStore.bot(selected)
  const channel = (): Channel | undefined => (bot() ? undefined : channelStore.channel(selected))
  const botName = (id: string) => chatStore.bot(id)?.name ?? 'Bot removido'
  /** The channel's members that still exist, on its floor. */
  const members = (): Bot[] => {
    const c = channel()
    if (!c) return []
    const ids = new Set(c.members)
    return sortBots(chatStore.bots.filter((b) => ids.has(b.id) && b.floor === c.floor))
  }
  // ThreadView reads only the id: a channel's thread loads like a bot's
  const threadOf = (c: Channel) => ({ id: c.id }) as Bot
  const findChannel = async (id: string): Promise<Channel | undefined> => {
    await channelStore.start()
    return channelStore.channel(id)
  }

  // ---------- frame ----------
  const center = h('div', { class: 'ch-center' })
  const main = h('main', { class: 'ch-main' })
  const box = h('div', { class: 'chat-screen' })
  const el = h('div', { class: 'backdrop chat-backdrop' }, box)
  const ctx = { root: el, state, toast }
  /** On a phone, the list (false) or what was opened from it (true). */
  const front = (on: boolean) => box.classList.toggle('at-main', on)

  void channelStore.start()
  /** A real floor (never 'all'): where a sentence is read and a new bot lands. */
  const homeFloor = () => (floor === 'all' ? opts.currentFloor() : floor)
  const automations = new AutomationsView({
    ...ctx,
    floor: () => floor,
    setFloor: (f) => setFloor(f),
    homeFloor,
    openBot: (id) => void select(id),
  })
  const connections = new ConnectionsView({
    ...ctx,
    floor: () => floor,
    editBot: (id) =>
      void select(id).then(() => {
        if (selected !== id || mode !== 'thread') return
        setSide('profile')
        profile.showConnections()
      }),
  })
  /** "＋ Novo bot" lands on this floor (the folder's "＋"), or on the floor in use. */
  const newBotOn = (f?: string) => {
    if (f) floor = f
    showGallery()
  }
  const newChannelOn = (f?: string) => {
    if (f) floor = f
    showChannelForm()
  }
  /** Automações from the footer show every floor; from a folder, that floor. */
  const automationsOn = (f?: string) => {
    floor = f ?? 'all'
    void showAutomations()
  }
  const connectionsAll = () => {
    floor = 'all'
    void showConnections()
  }
  const sidebar = new ChatSidebar({
    ...ctx,
    host: box,
    // a bot row is "current" only while its thread is on screen
    selected: () => (mode === 'thread' ? selected : null),
    select: (id, itemId) => void select(id, itemId),
    newBot: newBotOn,
    newChannel: newChannelOn,
    editChannel: (id) => {
      const c = channelStore.channel(id)
      if (c) showChannelForm(c)
    },
    removed: (id) => {
      if (id === selected && mode === 'thread') pickFirst()
    },
    openInbox: (f) => void showInbox(f),
    inbox: () => (mode === 'inbox' ? inbox.current : null),
    openAutomations: automationsOn,
    openConnections: connectionsAll,
    screen: () => (mode === 'automations' || mode === 'connections' ? mode : null),
    openPalette: () => palette.open(),
    close: () => void close(),
  })
  const inbox = new InboxView({
    ...ctx,
    open: (id) => void select(id),
    filtered: () => sidebar.render(),
  })
  const palette = new CommandPalette({
    ...ctx,
    // inside the screen, where the --ch-* colors live
    host: box,
    select: (id, itemId) => void select(id, itemId),
    openInbox: (f) => void showInbox(f),
    openAutomations: automationsOn,
    openConnections: connectionsAll,
    newBot: newBotOn,
    revealFloor: (f) => sidebar.revealFloor(f),
  })
  const runs = new RunsStrip((cell) => {
    const b = bot()
    if (b && cell.threadId === b.id) {
      void thread.reveal(cell.itemId).then((found) => {
        if (!found) toast('Essa rodada não está mais no fio.')
      })
    } else void select(cell.threadId, cell.itemId)
  })
  const channelHeader = new ChannelHeader({
    ...ctx,
    host: box,
    channel,
    members,
    edit: () => {
      const c = channel()
      if (c) showChannelForm(c)
    },
    remove: () => {
      const c = channel()
      if (c)
        void deleteChannel(ctx, c).then((gone) => {
          if (gone && selected === c.id) pickFirst()
        })
    },
    markUnread: () => {
      const c = channel()
      if (!c) return
      channelStore.markUnread(c.id).then(
        () => toast(`#${c.name} fica como não lido.`, 'ok'),
        (err: unknown) => toast(chatError(err), 'err'),
      )
    },
    openBot: (id) => void select(id),
    back: () => front(false),
    close: () => void close(),
  })
  const header = new ChatHeader({
    ...ctx,
    host: box,
    bot,
    screen: () => headerScreen(),
    profileOpen: () => side !== 'off' && mode === 'thread',
    toggleProfile: () => void toggleSide(),
    runNow: () => void runNow(),
    newConversation: () => void newConversation(),
    showInOffice: () => showInOffice(),
    showLog: () => void showLog(),
    exportMarkdown: () => void exportMarkdown(),
    back: () => front(false),
    close: () => void close(),
  })
  const thread = new ThreadView({
    bot,
    botName,
    live: (requestId) => state.permissions.has(requestId),
    activity: (botId) => botAgent(state, botId ? chatStore.bot(botId) : bot())?.activity ?? '',
    channel: () => {
      const c = channel()
      if (!c || mode !== 'thread') return null
      return { id: c.id, members, bot: (id) => chatStore.bot(id), reroute: (itemId, botId) => reroute(c.id, itemId, botId), menuHost: box }
    },
    respond: async (d) => {
      try {
        await window.office.respond(d)
      } catch (err) {
        throw new Error(chatError(err), { cause: err })
      }
    },
    toast,
    onSeen: () => scheduleRead(),
    suggest: (text) => composer.sendText(text),
  })
  const composer = new Composer({
    ...ctx,
    bot,
    channel,
    members,
    onSent: () => thread.toBottom(true),
    showRequest: (requestId) => {
      const id = thread.itemForRequest(requestId)
      if (id) void thread.reveal(id)
      else toast('O cartão desse pedido ainda não chegou ao fio.')
    },
  })
  const profile = new ProfilePanel({
    ...ctx,
    reveal: (itemId) => {
      void thread.reveal(itemId).then((found) => {
        if (!found) toast('Essa rodada não está mais no fio.')
      })
    },
    close: () => void backToSummary(),
    editAutomation: (target) => void showAutomations(target),
  })
  const inspector = new BotInspector({
    ...ctx,
    runNow: () => void runNow(),
    editProfile: () => setSide('profile'),
    reveal: (itemId) => {
      void thread.reveal(itemId).then((found) => {
        if (!found) toast('Essa rodada não está mais no fio.')
      })
    },
    close: () => setSide('off'),
  })

  main.append(header.el, runs.el, channelHeader.el, center)
  box.append(sidebar.el, main, inspector.el, profile.el)
  modalA11y(el, box, sidebar.heading)
  root.append(el)

  // files dropped anywhere on the conversation go to the message box
  const canDrop = () => mode === 'thread' && !!(bot() || channel())
  main.addEventListener('dragover', (e) => {
    if (!canDrop() || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    main.classList.add('drop-target')
  })
  main.addEventListener('dragleave', (e) => {
    if (!main.contains(e.relatedTarget as Node | null)) main.classList.remove('drop-target')
  })
  main.addEventListener('drop', (e) => {
    main.classList.remove('drop-target')
    if (!canDrop() || !e.dataTransfer?.files.length) return
    e.preventDefault()
    composer.attach([...e.dataTransfer.files])
    composer.focus()
  })

  // ---------- what the center shows ----------
  function setSide(next: Side): void {
    side = next
    localStorage.setItem(SIDE_KEY, next === 'off' ? 'off' : 'on')
    syncProfile()
    renderHeader()
  }

  /** ⓘ: the right column comes and goes (a profile with changes asks first). */
  async function toggleSide(): Promise<void> {
    if (side === 'off') return setSide('inspector')
    if (side === 'profile' && profile.hasChanges && !(await discardProfile())) return
    setSide('off')
  }

  /** The profile's ✕: back to the summary (a profile with changes asks first). */
  async function backToSummary(): Promise<void> {
    if (profile.hasChanges && !(await discardProfile())) return
    profile.show(undefined)
    setSide('inspector')
  }

  /** A channel's thread swaps the bot's header for the channel's. */
  function renderHeader(): void {
    const showChannel = mode === 'thread' && !!channel()
    header.el.hidden = showChannel
    channelHeader.el.hidden = !showChannel
    center.classList.toggle('is-channel', showChannel)
    if (showChannel) channelHeader.render()
    else header.render()
    runs.render(mode === 'thread' && !showChannel ? bot() : undefined)
  }

  function syncProfile(): void {
    const b = mode === 'thread' ? bot() : undefined
    const show = side !== 'off' && !!b
    inspector.el.hidden = !(show && side === 'inspector')
    profile.el.hidden = !(show && side === 'profile')
    box.classList.toggle('with-profile', show)
    if (show && side === 'inspector') inspector.show(b)
    else if (show) profile.show(b)
  }

  function showCenter(next: Mode, ...children: HTMLElement[]): void {
    mode = next
    center.className = `ch-center mode-${next}`
    center.replaceChildren(...children)
    front(true)
    syncProfile()
    renderHeader()
    sidebar.render()
  }

  function showGallery(fromEmpty = false): void {
    const hasBots = chatStore.bots.length > 0
    selected = fromEmpty ? null : selected
    showCenter(
      'gallery',
      botGallery({
        pitch: !hasBots,
        onPick: (t) => showForm(t),
        onCancel: hasBots && !fromEmpty ? () => (selected ? void select(selected) : pickFirst()) : undefined,
      }),
    )
    center.querySelector<HTMLElement>('.ch-tpl')?.focus()
  }

  function showForm(t: Parameters<typeof botForm>[1]): void {
    const form = botForm(
      {
        ...ctx,
        floor: () => (floor === 'all' ? opts.currentFloor() : floor),
        saved: (b) => {
          chatStore.upsertBot(b)
          void select(b.id)
        },
        cancel: () => showGallery(!chatStore.bots.length),
      },
      t,
    )
    showCenter('form', form.el)
    form.focus()
  }

  // ---------- Automações and Conexões (phase 2) ----------
  function headerScreen(): HeaderScreen | null {
    const where = floor === 'all' ? 'de todos os andares' : `do andar ${floorName(state, floor)}`
    if (mode === 'automations') return { title: 'Automações', sub: `A agenda e os eventos dos bots ${where}.`, icon: 'spark' }
    if (mode === 'connections') return { title: 'Conexões', sub: 'Os servidores MCP que cada bot enxerga.', icon: 'plug' }
    if (mode === 'inbox')
      return { title: 'Novidades', sub: 'O que cada bot disse por último, em todos os andares.', icon: 'inbox' }
    return null
  }

  /** Novidades: the last word of every bot and channel, on one of its tabs. */
  async function showInbox(filter: InboxFilter): Promise<void> {
    if (closed || !(await leaveAutomations())) return
    if (mode === 'thread' && profile.hasChanges && !(await discardProfile())) return
    localStorage.setItem(LAST_KEY, INBOX_ID)
    showCenter('inbox', inbox.el)
    inbox.show(filter)
    sidebar.render()
    inbox.focus()
  }

  /** An automation form with changes is open: leaving it asks first. */
  async function leaveAutomations(): Promise<boolean> {
    if (mode !== 'automations' || !automations.hasChanges) return true
    return confirmDialog(el, {
      title: 'Descartar a automação?',
      text: 'O que você preencheu no formulário e não salvou vai se perder.',
      confirm: 'Descartar',
      cancel: 'Continuar editando',
      danger: true,
    })
  }

  /**
   * The Automações screen: the list or the week, or a form when `target` is set (the profile's
   * "＋ Automação" or an automation of the bot); the form then goes back to the bot's thread.
   */
  async function showAutomations(target?: AutomationTarget): Promise<void> {
    if (closed || !(await leaveAutomations())) return
    const from = mode === 'thread' ? selected : null
    showCenter('automations', automations.el)
    if (target) automations.edit(target, from ? () => void select(from) : undefined)
    else {
      automations.show()
      automations.focus()
    }
  }

  async function showConnections(): Promise<void> {
    if (closed || !(await leaveAutomations())) return
    showCenter('connections', connections.el)
    connections.load()
    connections.focus()
  }

  /** "＋ Canal" or "Editar canal". */
  function showChannelForm(existing?: Channel): void {
    const back = selected
    const form = channelForm(
      {
        ...ctx,
        floor: () => floor,
        saved: (c) => void select(c.id),
        removed: () => pickFirst(),
        cancel: () => (back && (chatStore.bot(back) || channelStore.channel(back)) ? void select(back) : pickFirst()),
      },
      existing,
    )
    showCenter('form', form.el)
    form.focus()
  }

  async function reroute(channelId: string, itemId: string, botId: string): Promise<void> {
    try {
      await window.office.rerouteChannelMessage(channelId, itemId, botId)
      toast(`A mensagem foi para ${botName(botId)}.`, 'ok')
    } catch (err) {
      toast(chatError(err), 'err')
    }
  }

  function showError(): void {
    selected = null
    showCenter(
      'error',
      h(
        'div',
        { class: 'ch-empty ch-error', role: 'alert' },
        h('p', { class: 'ch-empty-title' }, 'Não consegui abrir os bots.'),
        h('p', {}, chatStore.error ?? ''),
        h('button', { type: 'button', class: 'btn', onclick: () => void chatStore.reload() }, 'Tentar de novo'),
      ),
    )
  }

  /** The first bot of the floor in use (else of any floor), or Novidades, or the gallery. */
  function pickFirst(): void {
    if (chatStore.error && !chatStore.bots.length) return showError()
    if (!chatStore.loaded) return showCenter('thread', h('div', { class: 'ch-empty' }, h('p', {}, 'Carregando os bots…')))
    if (!chatStore.bots.length) return showGallery(true)
    // a phone starts at the list: a thread it does not show must not be marked read
    if (onPhone()) {
      selected = null
      showCenter('thread')
      return void front(false)
    }
    const first = sortBots(botsOnFloor(chatStore.bots, floor))[0] ?? sortBots(botsOnFloor(chatStore.bots, 'all'))[0]
    if (first) return void select(first.id)
    void showInbox('all')
  }

  /** The floor picker of Automações (the sidebar shows every floor and has none). */
  function setFloor(f: string): void {
    floor = f
    if (mode === 'automations' || mode === 'connections') {
      sidebar.render()
      header.render()
      return mode === 'automations' ? automations.refresh() : connections.refresh()
    }
    sidebar.render()
  }

  async function select(id: string, itemId?: string): Promise<void> {
    if (closed) return
    if (!(await leaveAutomations())) return
    if (id !== selected && profile.hasChanges && !(await discardProfile())) return
    await chatStore.start()
    const b = chatStore.bot(id)
    const c = b ? undefined : await findChannel(id)
    const target = b ?? c
    if (closed) return
    if (!target) {
      toast('Esse fio não existe mais.', 'err')
      return pickFirst()
    }
    // the floor in use follows the thread: "＋ Novo bot" and "＋ Canal" land there
    floor = target.floor
    const changed = id !== selected || mode !== 'thread'
    selected = id
    localStorage.setItem(LAST_KEY, id)
    if (changed) {
      showCenter('thread', thread.el, composer.el)
      if (c) composer.setChannel(c)
      else composer.setBot(b)
      await thread.load(c ? threadOf(c) : (b as Bot))
    } else {
      sidebar.render()
      front(true)
      scheduleRead()
    }
    if (closed || selected !== id) return
    if (itemId && !(await thread.reveal(itemId))) toast('Essa mensagem não está mais no fio.')
    // on a phone the keyboard would cover half of the thread
    if (!onPhone()) composer.focus()
  }

  function discardProfile(): Promise<boolean> {
    return confirmDialog(el, {
      title: 'Descartar as alterações do perfil?',
      text: 'O que você mudou no perfil e não salvou vai se perder.',
      confirm: 'Descartar',
      cancel: 'Continuar editando',
      danger: true,
    })
  }

  // ---------- reading ----------
  function scheduleRead(): void {
    clearTimeout(readTimer)
    readTimer = window.setTimeout(() => {
      if (closed || mode !== 'thread' || !selected || document.visibilityState !== 'visible' || !thread.atBottom) return
      if (onPhone() && !box.classList.contains('at-main')) return
      if (channel()) channelStore.markRead(selected)
      else chatStore.markRead(selected)
    }, READ_MS)
  }

  // ---------- the bot's actions ----------
  async function runNow(): Promise<void> {
    const b = bot()
    if (!b) return
    try {
      await window.office.runBotNow(b.id)
      toast(`${b.name} começou a rodar.`, 'ok')
    } catch (err) {
      toast(chatError(err), 'err')
    }
  }

  async function newConversation(): Promise<void> {
    const b = bot()
    if (!b) return
    try {
      await window.office.newBotConversation(b.id)
      toast(`A próxima mensagem começa uma conversa nova com ${b.name}. O fio continua aqui.`, 'ok')
    } catch (err) {
      toast(chatError(err), 'err')
    }
  }

  function showInOffice(): void {
    const b = bot()
    const a = botAgent(state, b)
    if (!b) return
    if (!a) return toast(`${b.name} não está no escritório agora. Mande uma mensagem ou use Rodar agora e ele volta.`)
    openAgentPanel(a.id)
  }

  async function showLog(): Promise<void> {
    const b = bot()
    const a = botAgent(state, b)
    if (!b) return
    if (!a) return toast(`${b.name} não está no escritório agora. Os passos de cada rodada ficam no fio (clique na linha da rodada).`)
    const log = await state.log(a.id).catch((err: unknown) => {
      toast(chatError(err), 'err')
      return null
    })
    if (!log) return
    const entries = log.slice(-LOG_MAX)
    const body = h(
      'div',
      { class: 'panel-feed ch-log' },
      ...(entries.length ? entries.map(entryView) : [h('p', { class: 'ch-field-hint' }, 'O log está vazio.')]),
    )
    const done = () => w.remove()
    const w = modal(
      `Log de ${b.name}`,
      [body],
      [
        h(
          'span',
          { class: 'app-version' },
          log.length > LOG_MAX ? `As últimas ${LOG_MAX} de ${log.length} entradas` : `${log.length} entradas`,
        ),
        h('button', { class: 'btn btn-primary', onclick: done }, 'Fechar'),
      ],
      done,
    )
    w.classList.add('backdrop-chat-log')
    el.append(w)
    requestAnimationFrame(() => (body.scrollTop = body.scrollHeight))
  }

  async function exportMarkdown(): Promise<void> {
    const b = bot()
    if (!b) return
    try {
      let items: ThreadItem[] = []
      let before: string | undefined
      for (let i = 0; i < Math.ceil(BOT_LIMITS.threadItems / BOT_LIMITS.page); i++) {
        const page = await window.office.botThread(b.id, { before, limit: BOT_LIMITS.page })
        items = [...page.items, ...items]
        if (!page.more || !page.items.length) break
        before = page.items[0].id
      }
      if (!items.length) return toast(`A conversa com ${b.name} ainda está vazia.`)
      await saveMarkdown(exportFileName(b.name, 'chat'), threadMarkdown(b.name, items), toast, 'Conversa salva')
    } catch (err) {
      toast(chatError(err), 'err')
    }
  }

  // ---------- events ----------
  /** The bot or the channel on screen went away. */
  const gone = (): boolean => {
    if (mode !== 'thread' || !selected) return false
    return !bot() && !channel()
  }
  const offStore = chatStore.on(() => {
    if (closed) return
    channelStore.botsSeen(chatStore.bots)
    if (chatStore.error && !chatStore.bots.length) {
      if (mode !== 'error') showError()
      return
    }
    if (mode === 'error' || (mode === 'thread' && !selected) || gone()) return pickFirst()
    sidebar.render()
    renderHeader()
    composer.sync()
    if (!profile.el.hidden) profile.show(bot())
    if (!inspector.el.hidden) inspector.show(bot())
    if (mode === 'automations') automations.refresh()
    else if (mode === 'connections') connections.refresh()
    else if (mode === 'inbox') inbox.refresh()
  })
  const offChannels = channelStore.on(() => {
    if (closed) return
    if (gone()) return pickFirst()
    sidebar.render()
    renderHeader()
    composer.sync()
    if (mode === 'inbox') inbox.refresh()
  })
  const offItems = chatStore.onItem((threadId, item, added) => {
    if (closed) return
    inbox.itemArrived(threadId, item)
    if (threadId !== selected || mode !== 'thread') return
    thread.add(item)
    if (added && (item.kind === 'bot' || item.kind === 'approval')) {
      const what = item.kind === 'bot' ? snippet(item.text, 160) : `pede você: ${snippet(item.request.title, 120)}`
      const c = channel()
      const who = c ? `${botName(item.botId)} em #${c.name}` : botName(threadId)
      announce(`${who}: ${what}`, item.kind === 'approval' ? 'assertive' : 'polite')
    }
  })
  // agents and requests: status lines, the composer, the cards
  const offState = state.onChange(() => {
    if (closed || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (closed) return
      sidebar.render()
      renderHeader()
      composer.sync()
      if (mode === 'thread') thread.refresh()
      // the routines live in the office's state: the screen and the profile follow them
      if (mode === 'automations') automations.refresh()
      if (mode === 'inbox') inbox.refresh()
      if (!profile.el.hidden) profile.refresh()
      if (!inspector.el.hidden) inspector.show(bot())
    })
  })
  const onVisible = () => {
    if (document.visibilityState === 'visible') scheduleRead()
  }
  document.addEventListener('visibilitychange', onVisible)

  // ---------- keys and close ----------
  async function close(): Promise<void> {
    if (closed) return
    if (profile.hasChanges && !(await discardProfile())) return
    if (!(await leaveAutomations())) return
    closed = true
    screen = null
    palette.close()
    automations.dispose()
    clearTimeout(readTimer)
    cancelAnimationFrame(frame)
    offStore()
    offItems()
    offChannels()
    offState()
    document.removeEventListener('visibilitychange', onVisible)
    closeMenu()
    el.remove()
  }

  el.addEventListener('keydown', (e) => {
    // a window over the Chat (confirm, log) handles its own keys
    if (el.querySelector('.backdrop')) return e.stopPropagation()
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      if (closeMenu()) return e.stopPropagation()
      if (thread.searching) thread.closeSearch()
      else void close()
    } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && mode === 'thread' && selected) {
      e.preventDefault()
      thread.openSearch()
    } else if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      palette.toggle()
    }
    e.stopPropagation()
  })

  screen = {
    select: (id, itemId) => void select(id, itemId),
    close: () => void close(),
    agentId: () => (mode === 'thread' ? (botAgent(state, bot())?.id ?? null) : null),
  }

  // ---------- first paint ----------
  renderHeader()
  sidebar.render()
  syncProfile()
  void chatStore.start().then(async () => {
    if (closed) return
    const target = threadId ?? (onPhone() ? null : localStorage.getItem(LAST_KEY))
    if (!threadId && target === INBOX_ID && chatStore.bots.length) return void showInbox('all')
    // a channel's id waits for the channels; a bot's opens at once
    const on = chatStore.bot(target) ?? (target ? await findChannel(target) : undefined)
    if (closed) return
    if (on) void select(on.id)
    else if (threadId) {
      toast('Esse fio não existe mais.', 'err')
      pickFirst()
    } else pickFirst()
  })
}
