import './styles/index.css'
import { Game } from './game'
import { bindPerfKeys, perf } from './perf'
import { State } from './state'
import { Board } from './ui/board'
import { AgentPanel } from './ui/panel'
import { Dialog } from './ui/dialog'
import { Hud } from './ui/hud'
import { Radio } from './ui/radio'
import type { DataNotice, ProjectFloor } from '@shared/types'
import { DEFAULT_VIDEO, effectiveVideo, frameInterval } from '@shared/video'
import { openSkull } from './ui/skull'
import { openRoutines } from './ui/routines'
import { openReports } from './ui/reports'
import { copyReport, exportConversation } from './ui/export'
import { showDataNotice } from './ui/data'
import { mountUpdateNotice } from './ui/updates'
import { announce, isTyping, mountLiveRegions } from './ui/a11y'
import { openShortcuts } from './ui/shortcuts'
import { Tour } from './ui/tour'
import { autoStart, tourDone } from './ui/tour-plan'
import { openAbout } from './ui/about'
import { openBackstage, refreshBackstage } from './ui/backstage'
import { isSafe, sizeText } from './ui/backstage/worktrees'
import { openCoffee } from './ui/coffee'
import { Computer } from './ui/computer'
import { mountQuitBanner } from './ui/quit'
import { openFarAgent } from './ui/computers/agent'
import { hirable, openFarHire } from './ui/computers/hire'
import { mountRemoteRibbon } from './ui/computers/ribbon'
import { isPeerId } from '@shared/remote'
import { cleanError, confirmDialog, openNewAgent, openNewFloor, openResume, openRunSquad, openSettings, type SettingsTab } from './ui/modals'
import { osText } from './ui/os-text'
import { openStudio } from './ui/studio'
import { creativeReady } from '@shared/creative'
import { onStatus, readStatus, setLoginUrl } from './ui/studio/integrations'
import { studioProgress } from './ui/studio/session'
import { setCodexUsage } from './ui/studio/usage'
import { h, icon } from './ui/dom'
import { openMeetingRoom } from './meetings/open'
import { mountMeetingRoom } from './ui/meetings'
import { OPEN_AGENT_EVENT } from './ui/meetings/office'
import { meetingLive, onMeetingLive, setMeetingLive } from './meetings/live'
import { doNotDisturb, waitingSummary } from '@shared/meeting-map'
import { CHAT_DEFAULTS, CRM_APP_DEFAULTS } from '@shared/types'
import { openGithub } from './ui/github'
import { openFree } from './ui/free'
import { launchBar } from './ui/launch'
import { chatShowsAgent, chatStore, mountChat, openChat } from './ui/chat'
import { closeCrm, crmChatStore, crmScreenOpen, crmStore, mountCrm, openCrm } from './ui/crm'
import { botOf, onBotsIndex } from './ui/chat/bots-index'
import { badgeText, countsAsUnread } from '@shared/bots-view'
import { mobileHook } from './mobile/hook'
import { watchPhones } from './ui/mobile'

/** localStorage: '1' when the office lights are off (modo noturno). */
const NIGHT_KEY = 'office.night'

// Errors nobody caught go to the app log (userData/logs), so a broken screen leaves a trace.
window.addEventListener('error', (e) => {
  window.office.reportError({
    kind: 'error',
    message: String(e.message || e.error?.message || 'erro sem mensagem'),
    source: e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined,
    stack: e.error instanceof Error ? e.error.stack : undefined,
  })
})
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason
  window.office.reportError({ kind: 'rejection', message: r instanceof Error ? r.message : String(r), stack: r instanceof Error ? r.stack : undefined })
})

async function boot(): Promise<void> {
  const initial = await window.office.getState()
  const initialNotices = initial.dataNotices ?? []
  const state = new State(initial)
  const ui = document.getElementById('ui')!
  // The platform's classes make room for the window's own buttons; the phone has none.
  if (!mobileHook.mount) document.body.classList.add(`platform-${state.platform}`)
  // Empty from the start, so screen readers read what goes in later (AO-38).
  mountLiveRegions(document.body)

  // "Não perturbe" (RN-17): requests and deliveries that arrived during the meeting, for the summary at the end.
  const held = new Set<string>()
  const quiet = () => doNotDisturb(meetingLive(), state.settings.meetings)
  // It covers the Chat too (CB-11): what the bots write meanwhile waits in their threads, with no
  // toast, and the summary at the end counts what is still unread. By item id: an update keeps one.
  const heldChat = new Map<string, { thread: string; t: number }>()
  /** A bot's result goes to its thread, not to your office (Configurações → Chat → "Entregar também no escritório"). */
  const inChat = (agentId: string) => !!state.agents.get(agentId)?.bot && !(state.settings.chat ?? CHAT_DEFAULTS).deliverInOffice

  // Cards the player closed with "later" stay closed until they walk away and back.
  const dismissed = new Set<string>()
  let nearId: string | null = null

  const toast = (text: string, kind: 'info' | 'ok' | 'err' = 'info') => hud.toast(text, kind)

  /** Asks, then stops the claude process behind a terminal agent. Returns true if it closed. */
  const closeTerminal = async (id: string): Promise<boolean> => {
    const a = state.agents.get(id)
    if (!a) return false
    const yes = await confirmDialog(ui, {
      title: `Fechar a sessão de ${a.name}?`,
      text: osText(state.platform).closeSessionText(a.cwd.split(/[\\/]/).filter(Boolean).slice(-2).join('/')),
      confirm: 'Fechar sessão',
      cancel: 'Deixar viver',
      danger: true,
    })
    if (!yes || !state.agents.has(id)) return false
    game.ghostOut(id)
    return endTerminal(id, a.name)
  }

  /** Stops the claude process behind a terminal agent, no questions. Returns true if it closed. */
  const endTerminal = async (id: string, name: string): Promise<boolean> => {
    const r = await window.office.closeTerminal(id)
    if (r.ok) toast(`A sessão de ${name} foi encerrada.`, 'err')
    else toast(r.message ?? 'Não consegui fechar a sessão.', 'err')
    return r.ok
  }

  /**
   * Picked at the skull (already confirmed): the camera goes to the agent, the skull
   * strikes, and then its session ends. If that fails, the agent gets back up.
   */
  const dismiss = async (id: string) => {
    const a = state.agents.get(id)
    if (!a) return
    // An agent in a worktree asks first whether its copy stays or goes.
    if (a.source === 'office' && (await window.office.prepareFire(id).catch(() => 'cancelled')) === 'cancelled') return
    dialog.close()
    panel.close()
    const started = game.dismiss(id, () => {
      // it may have left on its own during the animation
      if (!state.agents.has(id)) return
      if (a.source === 'terminal') {
        void endTerminal(id, a.name).then((closed) => {
          if (!closed) game.revive(id)
        })
        return
      }
      window.office
        .fire(id)
        .then((note) => toast(`${a.name} saiu do escritório. A sessão foi encerrada.${note ? ` ${note}` : ''}`, 'err'))
        .catch((err) => {
          toast(cleanError(err), 'err')
          game.revive(id)
        })
    })
    if (!started) toast(`${a.name} já está de saída.`)
  }

  /**
   * "Novo agente". Conversar: pick a folder (and how free the agent is) and an agent shows
   * up there, waiting for your first message. Com tarefa and Squad finish inside the
   * dialog. On a project floor the folder is the project's.
   */
  const newAgent = async (tab?: 'summon') => {
    const far = game.currentFar
    if (far) {
      if (hirable(state).some((p) => p.id === far.peer!.id)) return newFarAgent(far.peer!.id, '', far.id)
      return toast(`Este andar é de ${far.peer!.name}, e daqui você não chama agentes nele. Para liberar, abra lá Configurações → Computadores.`)
    }
    return newAgentHere(tab)
  }

  /** "Novo agente" on a paired computer this one commands. */
  const newFarAgent = (peer: string, task: string, floor?: string) =>
    openFarHire(ui, state, {
      peer,
      floor,
      task,
      toast,
      elsewhere: (next, typed) => (next ? newFarAgent(next, typed) : void newAgentHere(typed ? 'hire' : undefined, typed)),
      hired: (id) => whenHere(id, () => {
        game.focusAgent(id)
        openFar(id)?.focusInput()
      }),
    })

  /** Runs once an agent of a paired computer shows up: the order's answer may come before the news of it. */
  const whenHere = (id: string, then: () => void) => {
    if (state.person(id)) return then()
    const off = state.onChange(() => {
      if (!state.person(id)) return
      stop()
      then()
    })
    const timer = setTimeout(() => stop(), 10_000)
    const stop = () => {
      off()
      clearTimeout(timer)
    }
  }

  const newAgentHere = async (tab?: 'summon' | 'hire', task?: string) => {
    const project = game.currentProject
    const choice = await openNewAgent(ui, state, project, { toast, tab, task, elsewhere: newFarAgent, hireSquad: project ? () => hireSquad(project) : undefined })
    if (choice?.kind !== 'summon') return
    try {
      const a = await window.office.summon(choice.cwd, choice.permissionMode, choice.brain, choice.worktree)
      const floor = state.settings.projects.find((p) => p.id === a.project)
      toast(floor && floor !== project ? `${a.name} está subindo para o andar ${floor.name}. Diga o que fazer.` : `${a.name} chegou. Diga o que fazer.`, 'ok')
      panel.open(a.id).then(() => panel.focusInput())
      game.focusAgent(a.id)
    } catch (err) {
      toast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err), 'err')
    }
  }

  const openItem = (agentId: string, itemId?: string, read = false) => {
    if (!dialog.open(agentId, itemId, read)) panel.open(agentId)
  }

  /** An orchestrator with its squad, in the Diretoria of the project's floor. */
  const hireSquad = (project: ProjectFloor) =>
    openRunSquad(ui, state, project, toast, (a) => {
      panel.open(a.id)
      game.focusAgent(a.id)
    })

  /** A project folder becomes a floor; the player rides up to it. */
  const newFloor = async () => {
    const floor = await openNewFloor(ui, state, toast)
    if (!floor) return
    game.setProjects(state.floors, state.everySquad)
    game.goFloor(state.settings.projects.findIndex((p) => p.id === floor.id) + 1)
    toast(`Andar ${floor.name} pronto. Quem você contratar ou chamar aqui trabalha em ${floor.cwd}.`, 'ok')
  }

  /** Estúdio criativo of a floor, full screen. */
  const studio = (floor: ProjectFloor) =>
    void openStudio(ui, state, floor, {
      toast,
      openAgent: (id) => {
        panel.open(id)
        game.focusAgent(id)
      },
    })
  // Every floor has its studio while Codex is ready: a button at the top opens it.
  let codexReady = false
  const studioLaunch = h('button', { class: 'studio-launch', hidden: true }, icon('spark', 16), 'Abrir estúdio criativo', h('small', {}, 'E'))
  studioLaunch.addEventListener('click', () => {
    const p = game.currentProject
    if (p && codexReady) studio(p)
  })
  // Every floor has its Sala de reunião: "Reunião" (or M) opens the one of the floor on screen.
  const meetingLaunch = h('button', { class: 'studio-launch meeting-launch' }, icon('mic', 16), 'Reunião', h('small', {}, 'G'))
  meetingLaunch.addEventListener('click', () => openMeetingRoom(game.currentFloorId))
  // Chat dos bots (CB-08): "Chat" (or C) opens the bots' DMs; the badge sums the unread over the bots.
  const chatBadge = h('span', { class: 'chat-launch-badge', hidden: true, 'aria-hidden': 'true' })
  const chatLaunch = h('button', { class: 'studio-launch chat-launch', 'aria-label': 'Chat dos bots' }, icon('message', 16), 'Chat', chatBadge, h('small', {}, 'C'))
  chatLaunch.addEventListener('click', () => openChat())
  // Sala de CRM (CR-04): "CRM" (or V) opens clients, deals and payments; only with "CRM (prévia)" on.
  // The badge counts what waits for you (phase 1: pending suggestions); zero hides it.
  // The demo (npm run demo, the CRM bench) shows the CRM with its in-memory data even when it is off.
  const crmOn = () => !!initial.forceCrm || (state.settings.crm ?? CRM_APP_DEFAULTS).enabled
  const crmBadge = h('span', { class: 'crm-launch-badge', hidden: true, 'aria-hidden': 'true' })
  const crmLaunch = h('button', { class: 'studio-launch crm-launch', 'data-tour': 'crm', 'aria-label': 'Sala de CRM', hidden: !crmOn() }, icon('users', 16), 'CRM', crmBadge, h('small', {}, 'V'))
  crmLaunch.addEventListener('click', () => openCrm())
  const launch = launchBar(studioLaunch, meetingLaunch, chatLaunch, crmLaunch)
  ui.append(launch.el)
  const syncAlert = () => launch.alert(!chatBadge.hidden || (!crmLaunch.hidden && !crmBadge.hidden))
  // The Sala de reunião screen opens on openMeetingRoom (map label, M, this button) and follows the recording.
  mountMeetingRoom(ui, state, { toast })
  // The Chat screen opens on openChat (C, this button, bot:open); its store loads now for the badge.
  mountChat(ui, state, { toast, currentFloor: () => game.currentFloorId })
  chatStore.on(() => {
    const n = chatStore.totalUnread()
    chatBadge.hidden = n === 0
    chatBadge.textContent = badgeText(n)
    syncAlert()
    chatLaunch.setAttribute('aria-label', n ? `Chat dos bots, ${n} ${n === 1 ? 'mensagem não lida' : 'mensagens não lidas'}` : 'Chat dos bots')
  })
  // The CRM screen opens on openCrm (V, this button); the linked ticket opens on the board, under it.
  mountCrm(ui, state, { toast, toastHost: (el) => hud.setToastHost(el), openTicket: (id) => board.open(id) })
  const crmBadgeSync = () => {
    const n = crmOn() ? crmStore.waiting() + crmChatStore.waiting() : 0
    crmBadge.hidden = n === 0
    crmBadge.textContent = badgeText(n)
    syncAlert()
    crmLaunch.setAttribute('aria-label', n ? `Sala de CRM, ${n} ${n === 1 ? 'item esperando você' : 'itens esperando você'}` : 'Sala de CRM')
  }
  crmStore.on(crmBadgeSync)
  crmChatStore.on(crmBadgeSync)
  /** "CRM (prévia)" turned on or off in Configurações: the button, the key and the store follow. */
  const syncCrm = () => {
    const on = crmOn()
    crmLaunch.hidden = !on
    if (on) {
      void crmStore.start()
      void crmChatStore.start()
    } else {
      crmBadge.hidden = true
      if (crmScreenOpen()) closeCrm()
    }
  }
  syncCrm()
  const syncLaunch = () => (studioLaunch.hidden = !codexReady || !game.currentProject)

  const radio = new Radio(document.getElementById('overlay')!)
  /** The phone's top bar follows the floor. */
  let floorChanged: () => void = () => undefined

  const game = new Game(document.getElementById('world')!, document.getElementById('overlay')!, state, {
    onAgentClick: (id, helper) => {
      if (isPeerId(id)) return void openFar(id)
      const items = state.itemsFor(id)
      if (!helper && (items.permissions.length || items.results.length)) openItem(id)
      panel.open(id, helper ?? null)
    },
    onMonitor: (id) => openComputer(id),
    onNear: (id) => {
      if (nearId && nearId !== id) {
        for (const p of state.itemsFor(nearId).permissions) dismissed.delete(p.id)
        for (const r of state.itemsFor(nearId).results) dismissed.delete(r.id)
      }
      nearId = id
      // "Não perturbe" (RN-17): during a meeting the card waits in the inbox.
      // With the Chat on this bot's thread, the card is in the thread only (CB-08).
      if (!id || dialog.isOpen || quiet() || chatShowsAgent(id) || mobileHook.away()) return
      const items = state.itemsFor(id)
      const first = items.permissions[0] ?? items.results[0]
      if (first && !dismissed.has(first.id)) openItem(id, first.id)
    },
    onSkull: () => openSkull(ui, state, dismiss),
    onComputer: () => void newAgent('summon'),
    onRunSquad: (project) => hireSquad(project),
    onStudio: (project) => studio(project),
    onMeeting: (floor) => openMeetingRoom(floor),
    onFloor: (n) => {
      hud.setFloors(game.floors, n)
      ribbon.floor(game.currentFar)
      syncLaunch()
      floorChanged()
    },
    onTv: () => void radio.toggle(),
    onCoffee: () => openCoffee(ui, state, toast),
    // Chat dos bots (CB-11): the "bot" chip on an agent's name opens the bot's thread
    botOf: (a) => botOf(a.id, a.bot),
    onBotTag: (botId) => openChat(botId),
    onRoutines: () => routinesHere(),
  })

  /** The routines board of the floor on screen. */
  function routinesHere(): void {
    openRoutines(ui, state, {
      toast,
      openAgent: (id) => {
        panel.open(id)
        game.focusAgent(id)
      },
      openResult: (agentId, resultId) => {
        game.focusAgent(agentId)
        openItem(agentId, resultId)
      },
      project: () => game.currentProject,
    })
  }

  // a bot renamed, recolored or with a new agent: the chips and diamonds follow (no per-frame work)
  onBotsIndex(() => game.refreshBots())

  /** The window of an agent of a paired computer: what it offers follows the level given over there. */
  const openFar = (id: string) => openFarAgent(ui, state, id, { goTo: (to) => game.focusAgent(to), toast })

  const settings = (tab?: SettingsTab) => openSettings(ui, state, toast, { tab, tour: replayTour })

  const hud = new Hud(ui, state, {
    openAgent: (id) => {
      if (isPeerId(id)) {
        game.focusAgent(id)
        return void openFar(id)
      }
      panel.open(id)
      game.focusAgent(id)
    },
    focusAgent: (id) => game.focusAgent(id),
    openItem: (agentId, itemId) => openItem(agentId, itemId),
    settings: (tab) => settings(tab),
    goHome: () => game.goHome(),
    zoom: (d) => game.zoom(d),
    toggleNight: () => setNight(!game.engine.night),
    newAgent: () => void newAgent(),
    goFloor: (n) => game.goFloor(n),
    newFloor: () => void newFloor(),
    accounts: () => settings('accounts'),
    computers: () => settings('computers'),
    reports: () => openReports(ui, state, { project: game.currentProject, toast }),
    quit: () => void window.office.quitApp().catch((err) => toast(cleanError(err), 'err')),
    mini: () => void window.office.petEnter(),
    free: (what) => openFree(ui, state, toast, what),
    github: () => github(),
    backstage: (tab) =>
      openBackstage(ui, state, {
        tab,
        toast,
        openAgent: (id) => {
          panel.open(id)
          game.focusAgent(id)
        },
      }),
    about: () =>
      openAbout(ui, {
        toast,
        openAgent: (id) => {
          panel.open(id)
          game.focusAgent(id)
        },
      }),
    board: (ticketId) => {
      if (ticketId) board.open(ticketId)
      else board.toggle()
    },
    resume: () =>
      openResume(ui, state, {
        openAgent: (id) => {
          panel.open(id).then(() => panel.focusInput())
          game.focusAgent(id)
        },
        toast,
      }),
  }, radio)

  // The agent's computer: from its monitor, "Ver a tela" on its name or on the panel, or O by its desk.
  const computer = new Computer(ui, state, {
    toast,
    talk: (id) => {
      if (panel.isOpen && panel.showing === id) return panel.close()
      void panel.open(id).then(() => panel.focusInput())
    },
    openItem: (agentId, itemId) => openItem(agentId, itemId),
  })
  function openComputer(id: string): void {
    panel.close()
    // a card left open waits in the inbox
    if (dialog.isOpen) dialog.close()
    computer.open(id, game.monitorRect(id))
  }

  radio.attach({ corners: () => game.tvCorners(), setOn: (on) => game.setTvOn(on) })

  const panel = new AgentPanel(ui, state, {
    goTo: (id) => game.goToAgent(id),
    seeScreen: (id) => openComputer(id),
    closeTerminal: (id) => void closeTerminal(id),
    openItem: (agentId, itemId, read) => openItem(agentId, itemId, read),
    toast,
    exportConversation: (id) => void exportConversation(state, id, toast),
    copyReport: (id) => void copyReport(state, id, toast),
    openResult: (id, entry) => dialog.showEntry(id, entry),
    focusCard: () => dialog.focus(),
    chooseAccount: (id, limit) => dialog.chooseAccount(id, limit),
  })
  mountQuitBanner(ui, state, toast)
  const ribbon = mountRemoteRibbon(ui, state, { goHome: () => game.goHome(), toast })
  // Once per start, after the office settles: copies nobody uses any more are only disk space.
  setTimeout(() => {
    void window.office
      .listWorktrees()
      .then((floors) => {
        const safe = floors.flatMap((f) => f.items).filter(isSafe)
        if (!safe.length) return
        const size = sizeText(safe.reduce((n, w) => n + (w.size ?? 0), 0))
        toast(`${safe.length === 1 ? '1 cópia esquecida ocupa' : `${safe.length} cópias esquecidas ocupam`} ${size}. Limpe em Bastidores (B) → Worktrees.`, 'info')
      })
      .catch(() => undefined)
  }, 30_000)

  const dialog = new Dialog(ui, state, {
    reply: (id) => {
      panel.open(id).then(() => panel.focusInput())
    },
    toast,
    exportConversation: (id) => void exportConversation(state, id, toast),
    figure: (id) => game.figure(id),
  })

  const board = new Board(ui, state, {
    currentProject: () => game.currentProject,
    openAgent: (id) => {
      panel.open(id)
      game.focusAgent(id)
    },
    toast,
  })

  // The meeting room's "Abrir com um agente" (RN-21) opens the agent's panel, like the board does.
  window.addEventListener(OPEN_AGENT_EVENT, (e) => {
    const id = (e as CustomEvent<{ agentId: string }>).detail?.agentId
    if (!id || !state.agents.has(id)) return
    panel.open(id)
    game.focusAgent(id)
  })

  const github = () => openGithub(ui, { toast, project: game.currentProject })

  if (!mobileHook.mount) watchPhones(state, toast)
  // On the phone (mobile.html) the keys and the dock become a tab bar and a menu (mobile/shell.ts).
  mobileHook.mount?.({
    ui,
    state,
    toast,
    onFloor: (cb) => (floorChanged = cb),
    openItem: (agentId, itemId) => openItem(agentId, itemId),
    closeItem: () => dialog.isOpen && dialog.close(),
    openAgent: (id) => void panel.open(id),
    focusAgent: (id) => game.focusAgent(id),
    showing: () => panel.showing,
    newAgent: () => void newAgent(),
    inbox: () => hud.toggleInbox(),
    chat: (threadId) => openChat(threadId),
    board: () => board.open(),
    meeting: () => openMeetingRoom(game.currentFloorId),
    studio: () => (codexReady && game.currentProject ? () => studio(game.currentProject!) : null),
    crm: () => (crmOn() ? () => openCrm() : null),
    reports: () => openReports(ui, state, { project: game.currentProject, toast }),
    backstage: () => hud.openBackstage(),
    github,
    resume: () => hud.openResume(),
    routines: () => routinesHere(),
    coffee: () => openCoffee(ui, state, toast),
    skull: () => openSkull(ui, state, dismiss),
    radio: () => void radio.toggle(),
    settings: (tab) => settings(tab),
    about: () => hud.openAbout(),
    goHome: () => game.goHome(),
    overview: () => game.overview(),
    night: () => setNight(!game.engine.night),
    counts: () => ({ chat: chatStore.totalUnread(), crm: crmOn() ? crmStore.waiting() + crmChatStore.waiting() : 0, review: state.reviewCount, inbox: state.inboxCount }),
    onCounts: (cb) => {
      chatStore.on(cb)
      crmStore.on(cb)
      crmChatStore.on(cb)
      state.onChange(cb)
    },
  })

  // T opens the board, like a shortcut in any kanban; N opens "Novo agente"; R the reports; I the inbox; O the computer of the agent beside you.
  window.addEventListener('keydown', (e) => {
    const a = document.activeElement
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement) return
    if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey && !board.isOpen) board.open()
    if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) openReports(ui, state, { project: game.currentProject, toast })
    if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) hud.openBackstage()
    if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop') && codexReady && game.currentProject) studio(game.currentProject)
    if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) setNight(!game.engine.night)
    if (e.key.toLowerCase() === 'g' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) openMeetingRoom(game.currentFloorId)
    if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) openChat()
    if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop') && crmOn()) openCrm()
    if (e.key.toLowerCase() === 'm' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) void window.office.petEnter()
    if (e.key.toLowerCase() === 'h' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) github()
    if (e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) hud.toggleInbox()
    if (e.key.toLowerCase() === 'o' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) {
      const id = game.deskNear ?? panel.showing
      if (id) openComputer(id)
      else toast('Chegue perto de um agente na mesa dele, ou clique no monitor, para ver a tela.')
    }
    if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !board.isOpen && !ui.querySelector('.backdrop')) {
      e.preventDefault()
      void newAgent()
    }
  })

  // ? lists every shortcut. Capture phase: it works over the board and windows too, which stop the keys they use.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTyping() || tour.showing) return
      e.preventDefault()
      e.stopPropagation()
      // over the Chat or the CRM, the list opens inside it (they sit above the other windows)
      const host = ui.querySelector<HTMLElement>('.crm-backdrop') ?? ui.querySelector<HTMLElement>('.chat-backdrop') ?? ui
      openShortcuts(host, state.platform, { tour: replayTour, crm: crmOn() })
    },
    true,
  )

  // Tour guiado: aponta o que fica escondido em teclas e ícones. Ele espera atrás de um
  // cartão, de uma janela ou do quadro e volta no mesmo passo quando eles fecham.
  const tourBlocked = () => dialog.isOpen || board.isOpen || !!ui.querySelector('.backdrop')
  const tour = new Tour(
    ui,
    {
      hasSpot: (id) => game.tourSpot(id) !== null,
      showSpot: (id, instant) => game.lookAtSpot(id, instant),
      spotOnPage: (id) => game.spotOnPage(id),
      release: () => game.followPlayer(),
      blocked: tourBlocked,
      paused: () => void dialog.focus(),
      toast: (text) => toast(text),
    },
    state.platform,
  )
  // After the window that offered it is gone and has given the focus back.
  function replayTour(): void {
    setTimeout(() => tour.start(), 0)
  }

  // Remember which card the player closed without deciding.
  const closeDialog = dialog.close.bind(dialog)
  dialog.close = () => {
    if (dialog.itemId && (state.permissions.has(dialog.itemId) || state.results.has(dialog.itemId))) dismissed.add(dialog.itemId)
    closeDialog()
  }

  // Modo noturno (L or the moon by the zoom), remembered on this machine
  function setNight(on: boolean): boolean {
    game.setNight(on)
    hud.setNight(on)
    localStorage.setItem(NIGHT_KEY, on ? '1' : '0')
    return on
  }
  setNight(localStorage.getItem(NIGHT_KEY) === '1')

  hud.setFloors(game.floors, game.currentFloor)
  syncLaunch()

  // The meeting recording (meetings/live.ts, fed by the meeting room screen): avatar, sign, TV.
  onMeetingLive((live) => {
    game.setMeeting(live)
    if (live) return
    // ended: what is still waiting in the inbox, and the bots' messages nobody read yet
    const waiting = [...held].filter((id) => state.permissions.has(id) || state.results.has(id)).length
    held.clear()
    const fromBots = [...heldChat.values()].filter((m) => {
      const b = chatStore.bot(m.thread)
      return !!b && !b.hidden && m.t > chatStore.lastReadAt(b)
    }).length
    heldChat.clear()
    const summary = waitingSummary(waiting)
    const lines = [
      summary ? `${summary}. I abre a caixa de entrada.` : '',
      fromBots ? `${fromBots === 1 ? '1 mensagem nova' : `${fromBots} mensagens novas`} dos bots. C abre o Chat.` : '',
    ].filter(Boolean)
    if (lines.length) toast(lines.join(' '), 'info')
  })
  // Codex signed in (now, or later from the studio's integrations): the floors get their studio room.
  onStatus((st) => {
    codexReady = creativeReady(st)
    game.setStudios(codexReady)
    syncLaunch()
  })
  void readStatus().catch(() => undefined)
  mountUpdateNotice(ui)

  // Configurações → Vídeo (AO-32): the fps limit and the effects apply live; on battery, Economia if asked.
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let video = effectiveVideo(state.settings.video ?? DEFAULT_VIDEO, state.onBattery)
  let videoKey = ''
  const applyVideo = () => {
    const was = video.saving
    video = effectiveVideo(state.settings.video ?? DEFAULT_VIDEO, state.onBattery)
    const reduced = video.effects === 'reduced' || reduceMotion.matches
    const key = JSON.stringify([video, reduced])
    if (key === videoKey) return
    if (videoKey && video.saving !== was) toast(video.saving ? 'Na bateria: o escritório entrou no modo Economia.' : 'Na tomada: a qualidade gráfica voltou ao normal.')
    videoKey = key
    game.setReducedEffects(reduced)
  }
  applyVideo()
  reduceMotion.addEventListener('change', applyVideo)

  state.onChange(() => {
    applyVideo()
    game.setProjects(state.floors, state.everySquad)
    syncLaunch()
    syncCrm()
    hud.render()
    panel.render()
    dialog.sync()
    board.render()
  })

  // Data files found corrupt (AO-24): one warning each, now and when the archive loads later.
  const noticed = new Set<string>()
  const notice = (n: DataNotice) => {
    if (noticed.has(n.id)) return
    noticed.add(n.id)
    showDataNotice(ui, n)
  }
  for (const n of initialNotices) notice(n)

  /** Requests of the paired computers this one commands: a toast for each new one, by id. */
  let farKnown = new Set(state.paired.waiting().requests.map((r) => r.id))
  const farNews = () => {
    const { requests } = state.paired.waiting()
    const fresh = requests.filter((r) => !farKnown.has(r.id))
    farKnown = new Set(requests.map((r) => r.id))
    for (const r of fresh.slice(0, 3)) {
      const a = state.person(r.agentId)
      const text = a && `${a.name}, em ${state.peerOf(r.agentId)?.name}, ${r.kind === 'question' ? 'tem uma pergunta' : r.kind === 'plan' ? 'trouxe um plano' : 'pede sua permissão'}. I abre a caixa de entrada.`
      if (text && !quiet()) toast(text)
      if (text) announce(text, quiet() ? 'polite' : 'assertive')
    }
  }

  window.office.onEvent((e) => {
    if (e.type === 'data:notice') return notice(e.notice)
    if (e.type === 'creative:progress') return studioProgress(e.jobId, e.text)
    if (e.type === 'creative:login-url') return setLoginUrl(e.url)
    if (e.type === 'creative:usage') return setCodexUsage(e.usage)
    if (e.type === 'agent:chat') return game.chat(e.fromId, e.toId, e.text)
    if (e.type === 'member:ended') return game.memberEnded(e.taskId, e.status, e.summary)
    // "Abrir a sala" no ícone da barra de menus (RN-08)
    if (e.type === 'meeting:open') return openMeetingRoom(e.floor)
    // Chat dos bots: the notification opens the thread (a click, so even during a meeting: nothing
    // else of the Chat opens by itself); the store (ui/chat/store) follows the rest, and the HUD has
    // nothing to redraw for them.
    if (e.type === 'bot:open') return openChat(e.threadId)
    if (e.type === 'bot:item') {
      // approvals are permission requests: `held` already counts them
      if (quiet() && e.item.kind !== 'approval' && countsAsUnread(e.item)) heldChat.set(e.item.id, { thread: e.threadId, t: e.item.t })
      return
    }
    if (e.type === 'bots' || e.type === 'botTriggers' || e.type === 'channels') return
    // Clique na notificação do sistema: o cartão abre na hora, sem esperar a caminhada.
    if (e.type === 'notice:open') {
      dismissed.delete(e.itemId)
      if (dialog.itemId !== e.itemId) openItem(e.agentId, e.itemId)
      return game.focusAgent(e.agentId)
    }
    // Every 3 s: redraw only the info card (it also ticks the reset countdowns), not the whole HUD.
    if (e.type === 'system') {
      state.system = e.system
      return hud.renderInfo()
    }
    // A new scan of what the agents left running: the card and the open Bastidores window.
    if (e.type === 'backstage') {
      state.backstage = e.processes
      hud.renderInfo()
      return refreshBackstage()
    }
    // The floor under your feet goes when its computer does: say why you are back downstairs.
    if (e.type === 'remote:office' && !e.patch) {
      const peer = game.currentFar?.peer
      if (peer?.id === e.peerId) toast(`Os andares de ${peer.name} saíram da tela. Você voltou para o térreo.`)
    }
    if (e.type === 'remote:did') return toast(e.text)
    const before = e.type === 'ticket:upsert' ? state.tickets.get(e.ticket.id) : undefined
    state.apply(e)
    if (e.type === 'remote:office') farNews()
    if (e.type === 'result:changes') dialog.syncChanges(e.resultId)
    if (e.type === 'ticket:upsert' && e.ticket.status !== before?.status) {
      const by = e.ticket.activity.at(-1)?.actor
      if (e.ticket.status === 'review' && by?.kind === 'agent') toast(`${by.name} entregou o ${e.ticket.key}. Está esperando sua revisão no quadro.`, 'ok')
      else if (!before && e.ticket.reporter.kind === 'agent') toast(`${e.ticket.reporter.name} abriu o ${e.ticket.key}: ${e.ticket.title}`, 'info')
    }
    if (e.type === 'permission:new') {
      const a = state.agents.get(e.request.agentId)
      const hold = quiet()
      if (hold) held.add(e.request.id)
      else if (a && !chatShowsAgent(a.id)) toast(`${a.name} está indo até a sua sala.`, 'info')
      // Interrupts the screen reader: the agent is stopped until the player decides.
      // The Chat announces its own cards when it shows this bot's thread.
      if (a && !chatShowsAgent(a.id)) {
        const r = e.request
        const what = r.kind === 'question' ? 'tem uma pergunta' : r.kind === 'plan' ? 'trouxe um plano' : 'pede sua permissão'
        const detail = r.kind === 'tool' && r.detail ? ` ${r.detail.split('\n')[0].slice(0, 100)}.` : ''
        const how = r.kind === 'question' ? 'Abra o cartão para responder.' : `Enter no cartão permite, ${state.platform === 'darwin' ? 'Command' : 'Control'} Backspace nega. I abre a caixa de entrada.`
        announce(`${a.name} ${what}: ${r.title.replace(/[.?!:]*$/, '')}.${detail} ${how}`, hold ? 'polite' : 'assertive')
      }
    } else if (e.type === 'result:new') {
      const a = state.agents.get(e.result.agentId)
      // A bot's answer lands in its thread (the Chat button counts it); only a failure gets a toast.
      if (a && inChat(a.id)) {
        if (e.result.isError && !quiet() && !chatShowsAgent(a.id)) toast(`${a.name} teve um problema. C abre o Chat.`, 'err')
      } else if (quiet()) held.add(e.result.id)
      else if (a) toast(e.result.isError ? `${a.name} teve um problema.` : `${a.name} terminou e vai te entregar o resultado.`, e.result.isError ? 'err' : 'ok')
    }
  })

  // F3 (or ?perf) shows fps, draw calls and GPU memory; the bench reads the same numbers.
  bindPerfKeys()
  perf.source('overlays', () => game.overlays.count)
  perf.source('agentes', () => state.agents.size)

  // AO-29: draw only when it shows. Something moving: up to the fps limit; a still office: a slow
  // tick (IDLE_FPS); another app in front: BLUR_FPS; window hidden or minimized: no drawing at all,
  // while a timer keeps the agents walking so they are where they should be on return.
  // Screenshot and bench runs never show their window, so they count as visible and focused.
  const headless = new URLSearchParams(location.search).has('shots')
  // `hidden` lets a headless run act as minimized (AGENT_OFFICE_EVAL="__loop.hidden = true")
  const loop = { hidden: false, draws: 0 }
  const hidden = () => loop.hidden || (!headless && document.visibilityState === 'hidden')
  let stepped = performance.now()
  let drawnAt = 0
  /** Tells the paired computers where the player is: only when it moved, at most five times a second. */
  let told = ''
  let toldAt = 0
  const tellWhere = (now: number) => {
    if (!state.remote.peers.length) return void (told = '')
    if (now - toldAt < 200) return
    toldAt = now
    const at = game.standing
    const key = JSON.stringify(at)
    if (key === told) return
    told = key
    window.office.presence(at)
  }
  /** Moves the world to `now` in steps of at most 50 ms; long gaps (hidden for minutes) are cut at `capS`. */
  const advance = (now: number, capS: number): number => {
    const dt = Math.min(capS, Math.max(0, (now - stepped) / 1000))
    stepped = now
    for (let left = dt; left > 1e-6; left -= 0.05) game.update(Math.min(0.05, left))
    tellWhere(now)
    return dt
  }
  const frame = (now: number) => {
    requestAnimationFrame(frame)
    if (hidden()) return
    const wait = frameInterval({ fpsLimit: video.fpsLimit, busy: game.busy, focused: headless || document.hasFocus(), fullSpeed: perf.recording })
    // 2 ms of slack: animation frames land a little early or late
    if (now - drawnAt < wait - 2) return
    drawnAt = now
    perf.begin()
    // the slow tick moves the world by its whole gap; a frame stalled longer moves it by 100 ms at most
    advance(now, 0.1)
    radio.update()
    game.draw()
    tour.update()
    loop.draws++
    perf.frame(game.engine.draws)
  }
  requestAnimationFrame(frame)
  setInterval(() => {
    if (hidden()) advance(performance.now(), 30)
  }, 250)
  document.addEventListener('visibilitychange', () => {
    if (!hidden()) game.wake()
  })

  // First opening: the tour once, after the office shows up and with no card on screen.
  // Screenshot and bench runs skip it; AGENT_OFFICE_TOUR=1 forces it.
  const forceTour = !!initial.forceTour
  if (!headless || forceTour) {
    const tryTour = () => {
      const go = autoStart({ done: tourDone(localStorage), forced: forceTour, blocked: tourBlocked() })
      if (go === 'wait') setTimeout(tryTour, 500)
      else if (go === 'start') tour.start()
    }
    setTimeout(tryTour, 1500)
  }

  if (import.meta.env.DEV || new URLSearchParams(location.search).has('shots')) Object.assign(window, {
      __game: game,
      __state: state,
      __perf: perf,
      __loop: loop,
      __panel: panel,
      __dialog: dialog,
      __board: board,
      __computer: computer,
      __tour: tour,
      // RN-17: AGENT_OFFICE_EVAL="__setMeetingLive({ floor: 'terreo', startedAt: Date.now() - 754000 })"
      __setMeetingLive: setMeetingLive,
      // CR-07: npm run bench -- --crm opens the CRM with 2 000 customers and scrolls its table
      __crmBench: async (ms: number) => (await import('./ui/crm/bench')).crmBench(ms),
    })
}

boot().catch((err) => {
  window.office.reportError({ kind: 'error', message: `Falha ao iniciar: ${err instanceof Error ? err.message : String(err)}`, stack: err instanceof Error ? err.stack : undefined })
  document.body.textContent = `Falha ao iniciar: ${err instanceof Error ? err.message : String(err)}`
})
