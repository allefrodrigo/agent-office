import { canAddFloor } from '@shared/projects'
import type { AgentStatus, AgentSummary } from '@shared/types'
import type { SettingsTab } from '../modals'
import type { State } from '../../state'
import { DEFAULT_BRAND } from '../../world/brand'
import { isPeerId } from '@shared/remote'
import { arrowList, asDialog, keepFocus, rove } from '../a11y'
import { accountChip } from '../accounts'
import { farFloorLabel, LINK } from '../computers/text'
import { formatCost, h, icon, timeAgo } from '../dom'
import { memoryLevel } from '@shared/economy'
import { branchChip, helpersChip, tokensLabel, warnTokens } from '../panel'
import { portrait } from '../portrait'
import type { Radio } from '../radio'
import { InfoCard } from './info'

export interface HudActions {
  openAgent(id: string): void
  focusAgent(id: string): void
  openItem(agentId: string, itemId: string): void
  /** Configurações, on a tab (missing = the one of the last time). */
  settings(tab?: SettingsTab): void
  goHome(): void
  zoom(delta: number): void
  /** Modo noturno on or off; returns the new state. */
  toggleNight(): boolean
  resume(): void
  /** "Novo agente": talk, give a task or bring up a squad. */
  newAgent(): void
  board(ticketId?: string): void
  /** Take the elevator to a floor (0 = térreo). */
  goFloor(n: number): void
  /** Add a floor for a project folder. */
  newFloor(): void
  /** Computadores: the paired ones. */
  computers(): void
  /** Claude accounts: logins and which floor uses which. */
  accounts(): void
  /** Relatórios: spend by project, from the cost book. */
  reports(): void
  /** Sobre: version, machine and "Pedir para um agente me atualizar" (the version chip). */
  about(): void
  /** Bastidores: background processes, MCP servers and skills. */
  backstage(tab?: 'bg' | 'mcp' | 'skills' | 'wt'): void
  /** "Liberar RAM" and "Liberar CPU": what can take weight off the machine. */
  free(what: 'ram' | 'cpu'): void
  /** GitHub: open issues and PRs. */
  github(): void
  /** Sair do Agent Office: asks, waits for the agents or interrupts them. */
  quit(): void
  /** Modo mini: the office hides and the agents go live on the bottom of the screen. */
  mini(): void
}

const COMPACT_KEY = 'roster-compact'

/** Roster order: amber (waiting on you) on top, then red (failed, busy), grey, and green (free) at the bottom. */
function rosterRank(a: AgentSummary, pending: boolean): number {
  if (pending || a.status === 'waiting') return 0
  switch (a.status) {
    case 'error':
      return 1
    case 'working':
    case 'starting':
      return 2
    case 'stopped':
      return 3
    default:
      return 4
  }
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  starting: 'Chegando',
  working: 'Trabalhando',
  waiting: 'Esperando você',
  done: 'Terminou',
  idle: 'Livre',
  error: 'Com problema',
  stopped: 'Parado',
}

/** Brand bar, agent roster, bottom dock, inbox popover and toasts. */
export class Hud {
  private roster: HTMLDivElement
  private rosterList: HTMLDivElement
  private rosterCount: HTMLSpanElement
  private stats: HTMLDivElement
  private inboxBtn: HTMLButtonElement
  /** Moon by day (turns the lights off), sun by night. */
  private nightBtn: HTMLButtonElement
  private inboxBadge: HTMLSpanElement
  private inbox: HTMLDivElement
  /** Amber dot on the gear while the terminal bridge is installed but not listening. */
  private gearAlert: HTMLSpanElement
  private phoneBtn: HTMLButtonElement
  private gearBtn: HTMLButtonElement
  private dockName: HTMLSpanElement
  private dockPortrait: HTMLSpanElement
  private toasts: HTMLDivElement
  /** Plan limits and system load. */
  private infoCard: InfoCard
  private boardBtn: HTMLButtonElement
  private boardBadge: HTMLSpanElement
  private floorsEl: HTMLDivElement
  private floorNames: string[] = ['Térreo']
  private floor = 0
  /** Roster row that Tab lands on (roving tabindex); kept across redraws. */
  private rosterActive: string | null = null

  constructor(
    root: HTMLElement,
    private state: State,
    private actions: HudActions,
    radio: Radio,
  ) {
    const mac = state.platform === 'darwin'
    this.nightBtn = h('button', { onclick: () => this.setNight(actions.toggleNight()) })
    this.stats = h('div', { class: 'brand-stats' })
    const brand = h(
      'div',
      { class: 'brand' + (mac ? ' brand-mac' : '') },
      h('div', { class: 'brand-row' }, h('span', { class: 'brand-mark' }, '✳'), h('span', { class: 'brand-name' }, 'Agent Office'), h('button', { class: 'brand-version', title: `Sobre o Agent Office (build de ${__APP_BUILD__})`, onclick: () => actions.about() }, `v${__APP_VERSION__}`)),
      this.stats,
    )

    this.rosterCount = h('span', { class: 'roster-count' })
    this.rosterList = h('div', { class: 'roster-list', role: 'list', 'aria-label': 'Agentes: setas para escolher, Enter abre o painel' })
    arrowList(this.rosterList, '.roster-row')
    this.rosterList.addEventListener('focusin', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.roster-row')
      if (row) this.rosterActive = row.dataset.focusKey ?? null
    })
    const compact = localStorage.getItem(COMPACT_KEY) === '1'
    const compactBtn = h('button', {
      class: 'icon-btn roster-compact-btn',
      title: 'Modo compacto',
      'aria-pressed': String(compact),
      onclick: () => {
        const on = this.roster.classList.toggle('compact')
        compactBtn.setAttribute('aria-pressed', String(on))
        localStorage.setItem(COMPACT_KEY, on ? '1' : '0')
      },
    }, icon('compact', 14))
    this.roster = h(
      'div',
      { class: 'roster card' + (compact ? ' compact' : ''), 'data-tour': 'roster' },
      h('div', { class: 'roster-head' }, icon('users', 16), h('span', {}, 'Agentes'), this.rosterCount, compactBtn),
      this.rosterList,
    )

    this.inboxBadge = h('span', { class: 'badge hidden' })
    this.inboxBtn = h('button', { class: 'dock-btn', 'data-tour': 'inbox', title: 'Caixa de entrada (I)', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.toggleInbox() }, icon('inbox'), this.inboxBadge)
    this.gearAlert = h('span', { class: 'dock-alert hidden' })
    this.gearBtn = h('button', { class: 'dock-btn', title: 'Configurações', onclick: () => actions.settings(this.bridgeFailing() ? 'agents' : undefined) }, icon('gear'), this.gearAlert)
    this.boardBadge = h('span', { class: 'badge badge-review hidden' })
    this.phoneBtn = h('button', { class: 'dock-phone', onclick: () => actions.settings('mobile') }, icon('phone', 16))
    this.boardBtn = h('button', { class: 'dock-btn', 'data-tour': 'board', title: 'Quadro de tickets (T)', onclick: () => actions.board() }, icon('kanban'), this.boardBadge)
    this.dockName = h('span', { class: 'dock-name' })
    this.dockPortrait = h('span', { class: 'dock-portrait' })
    const dock = h(
      'div',
      { class: 'dock card' },
      // Identity only: Configurações has one door, the gear.
      h('span', { class: 'dock-me', title: 'Você' }, this.dockPortrait, h('span', { class: 'dot dot-you' }), this.dockName),
      h('div', { class: 'dock-sep' }),
      h('button', { class: 'dock-primary', 'data-tour': 'new-agent', title: 'Conversar, dar uma tarefa ou subir um squad (N)', onclick: () => actions.newAgent() }, icon('plus'), 'Novo agente'),
      this.inboxBtn,
      this.boardBtn,
      h('button', { class: 'dock-btn', title: 'Relatórios: gasto por projeto, agente e modelo (R)', onclick: () => actions.reports() }, icon('report')),
      h('button', { class: 'dock-btn', title: 'Bastidores: segundo plano, MCP e skills (B)', onclick: () => actions.backstage() }, icon('rack')),
      h('button', { class: 'dock-btn', title: 'GitHub: issues e PRs abertos (H)', 'aria-label': 'GitHub: issues e PRs abertos', onclick: () => actions.github() }, icon('branch')),
      h('button', { class: 'dock-btn', 'data-tour': 'resume', title: 'Central de resume: sessões recentes e quem já trabalhou aqui', onclick: () => actions.resume() }, icon('history')),
      h('button', { class: 'dock-btn', 'data-tour': 'home', title: 'Ir para minha sala', onclick: () => actions.goHome() }, icon('home')),
      h('button', { class: 'dock-btn', title: 'Modo mini: os agentes na base da tela (M)', onclick: () => actions.mini() }, icon('bot')),
      radio.button,
      this.gearBtn,
      h('button', { class: 'dock-btn dock-quit', title: 'Sair do Agent Office', 'aria-label': 'Sair do Agent Office', onclick: () => actions.quit() }, icon('power')),
    )
    const zoom = h(
      'div',
      { class: 'zoom card' },
      h('button', { title: 'Aproximar', onclick: () => actions.zoom(1) }, icon('zoomIn', 16)),
      h('button', { title: 'Afastar', onclick: () => actions.zoom(-1) }, icon('zoomOut', 16)),
      this.nightBtn,
      this.phoneBtn,
    )
    this.floorsEl = h('div', { class: 'floors card', 'data-tour': 'floors' })
    // Toasts and the radio card stack above the elevator panel, which grows with every floor.
    new ResizeObserver(() => document.documentElement.style.setProperty('--floors-h', `${this.floorsEl.offsetHeight}px`)).observe(this.floorsEl)
    this.infoCard = new InfoCard(state, actions, (t, k) => this.toast(t, k))
    const side = h('div', { class: 'hud-side' + (mac ? ' hud-side-mac' : '') }, this.infoCard.info)
    this.inbox = h('div', { class: 'inbox card hidden' })
    // A popover, not a modal: the office goes on behind it. ↑/↓ pick, Enter opens, Esc closes.
    asDialog(this.inbox, { modal: false, label: 'Caixa de entrada' })
    arrowList(this.inbox, '.inbox-row')
    this.inbox.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      this.hideInbox()
      this.inboxBtn.focus()
    })
    // Read by screen readers as they come, without interrupting.
    this.toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' })
    root.append(brand, side, this.roster, dock, zoom, this.floorsEl, this.inbox, this.toasts)
    document.addEventListener('pointerdown', (e) => {
      if (!this.inbox.classList.contains('hidden') && !this.inbox.contains(e.target as Node) && !this.inboxBtn.contains(e.target as Node)) {
        this.hideInbox()
      }
    })
    this.render()
  }

  /** Hooks installed but the bridge server is not listening: terminal sessions are lost. */
  private bridgeFailing(): boolean {
    const b = this.state.bridge
    return b.installed && !b.listening
  }

  render(): void {
    const rank = (a: AgentSummary) => {
      const items = this.state.itemsFor(a.id)
      return rosterRank(a, items.permissions.length + items.results.length > 0)
    }
    const agents = [...this.state.agents.values()].sort((a, b) => rank(a) - rank(b) || a.desk - b.desk)
    const working = agents.filter((a) => a.status === 'working' || a.status === 'starting').length
    const waiting = this.state.inboxCount
    this.stats.textContent = agents.length
      ? `${working} trabalhando${waiting ? ` · ${waiting} esperando você` : ''}`
      : 'Nenhum agente ainda'
    const far = this.farGroups()
    const total = agents.length + far.reduce((n, g) => n + g.agents.length, 0)
    this.rosterCount.textContent = String(total)
    this.roster.classList.toggle('hidden', total === 0)

    keepFocus(this.rosterList, () =>
      this.rosterList.replaceChildren(
        ...agents.map((a) => this.rosterRow(a)),
        ...far.flatMap((g) => [h('div', { class: 'roster-group' }, h('span', { class: 'dot', style: `background:${g.color}` }), g.name), ...g.agents.map((a) => this.farRow(a))]),
      ),
    )
    const rows = [...this.rosterList.querySelectorAll<HTMLElement>('.roster-row')]
    const active = rows.findIndex((r) => r.dataset.focusKey === this.rosterActive)
    rove(rows, Math.max(0, active))

    const n = this.state.inboxCount
    this.inboxBadge.textContent = String(n)
    this.inboxBadge.classList.toggle('hidden', n === 0)
    this.inboxBtn.classList.toggle('pulse', n > 0)
    const review = this.state.reviewCount
    this.boardBadge.textContent = String(review)
    this.boardBadge.classList.toggle('hidden', review === 0)
    this.boardBtn.title = review ? `Quadro de tickets (T): ${review} esperando revisão` : 'Quadro de tickets (T)'
    const failing = this.bridgeFailing()
    this.gearAlert.classList.toggle('hidden', !failing)
    const online = this.state.mobile.phones.filter((p) => p.online)
    this.phoneBtn.classList.toggle('on', online.length > 0)
    this.phoneBtn.title = online.length ? `Celular conectado: ${online.map((p) => p.name).join(', ')}` : 'Abrir o escritório no celular'
    this.phoneBtn.setAttribute('aria-label', this.phoneBtn.title)
    this.gearBtn.title = failing ? 'Ponte do terminal com erro: abra Configurações' : 'Configurações'
    this.dockName.textContent = this.state.settings.playerName
    this.dockPortrait.replaceChildren(portrait(this.state.settings.playerLook, 26))
    if (!this.inbox.classList.contains('hidden')) this.renderInbox()
    this.renderInfo()
    this.renderFloors()
  }

  /** Floors the elevator serves and the one the player is on. */
  setFloors(names: string[], current: number): void {
    this.floorNames = names
    this.floor = current
    this.renderFloors()
  }

  /** The agents of each paired computer, in the roster's order. */
  private farGroups(): { name: string; color: string; agents: AgentSummary[] }[] {
    const out: { name: string; color: string; agents: AgentSummary[] }[] = []
    for (const p of this.state.remote.peers) {
      const agents = this.state.paired.agentsOf(p.id)
      if (!agents.length) continue
      const rank = (a: AgentSummary) => rosterRank(a, this.farPending(a.id))
      out.push({ name: p.name, color: this.state.paired.peer(p.id)!.color, agents: [...agents].sort((a, b) => rank(a) - rank(b) || a.desk - b.desk) })
    }
    return out
  }

  private farPending(agentId: string): boolean {
    const items = this.state.farItems(agentId)
    return items.requests.length + items.results.length > 0
  }

  /** Agents busy or waiting on a floor: each one on its project's floor, or downstairs. */
  private floorActivity(n: number): { count: number; waiting: boolean } {
    let count = 0
    let waiting = false
    const floorId = this.state.floors[n - 1]?.id
    if (isPeerId(floorId)) {
      for (const a of this.state.everyone()) {
        if (a.project !== floorId) continue
        const pending = this.farPending(a.id) || a.status === 'waiting'
        if (pending || a.status === 'working' || a.status === 'starting' || a.subagents?.length) count++
        waiting ||= pending
      }
      return { count, waiting }
    }
    for (const a of this.state.agents.values()) {
      const items = this.state.itemsFor(a.id)
      const pending = items.permissions.length + items.results.length > 0 || a.status === 'waiting'
      // A project agent with something for you takes the elevator to wherever you are.
      const home = this.state.floorOf(a)
      const floor = home > 0 && pending && !this.state.floors[this.floor - 1]?.peer ? this.floor : home
      if (floor !== n) continue
      if (pending || a.status === 'working' || a.status === 'starting' || a.subagents?.length) count++
      waiting ||= pending
    }
    return { count, waiting }
  }

  /** Elevator panel: one button per floor, top floor first, with a badge for activity elsewhere. */
  private renderFloors(): void {
    const names = this.floorNames
    const groups = new Map<string, HTMLElement[]>()
    const floors = this.state.floors
    names.forEach((name, n) => {
        const act = this.floorActivity(n)
        const badge = n !== this.floor && act.count ? h('span', { class: `badge${act.waiting ? '' : ' badge-review'}`, title: act.waiting ? 'Alguém esperando você neste andar' : 'Agentes trabalhando neste andar' }, String(act.count)) : null
        const f = floors[n - 1]
        const peer = f?.peer
        const siblings = peer ? floors.filter((x) => x.peer?.id === peer.id).map((x) => x.id) : []
        const row = h(
          'button',
          {
            class: `floor-btn${peer ? ' floor-far' : ''}${n === this.floor ? ' on' : ''}${badge && act.waiting ? ' pulse' : ''}`,
            ...(peer ? { style: `--peer:${peer.color}` } : {}),
            title: n === this.floor ? `Você está no ${name}` : peer ? `Ver ${name}, em ${peer.name}` : `Ir para ${name} pelo elevador`,
            onclick: () => this.actions.goFloor(n),
          },
          h('span', { class: 'floor-num' }, n === 0 ? 'T' : peer ? farFloorLabel(f.id, siblings) : String(n)),
          h('span', { class: 'floor-name' }, name),
          badge,
        )
        const at = peer?.id ?? ''
        groups.set(at, [row, ...(groups.get(at) ?? [])])
      })
    // Paired computers on top, each under its name and connection; this one at the bottom, by the ground.
    const peers = this.state.remote.peers.filter((p) => p.watch || groups.has(p.id))
    const rows = peers.flatMap((p) => {
      const link = LINK[p.link]
      return [
        h(
          'button',
          { class: 'floors-group', style: `--peer:${this.state.paired.peer(p.id)?.color}`, title: link.help ?? `${p.name}: ${link.label.toLowerCase()}. Clique para gerenciar os computadores.`, onclick: () => this.actions.computers() },
          h('span', { class: `dot dot-${link.dot}` }),
          h('span', { class: 'floors-group-name' }, p.name),
          p.link === 'online' ? null : h('small', {}, link.label),
        ),
        ...(groups.get(p.id) ?? []),
      ]
    })
    if (peers.length) rows.push(h('div', { class: 'floors-group' }, h('span', { class: 'floors-group-name' }, 'Este computador')))
    rows.push(...(groups.get('') ?? []))
    const add = canAddFloor(this.state.settings.projects)
      ? h('button', { class: 'floor-btn floor-add', title: 'Um andar para um projeto: quem você contrata ou chama lá trabalha na pasta dele. Com o ChatGPT (Codex) conectado, todo andar tem seu estúdio criativo.', onclick: () => this.actions.newFloor() }, h('span', { class: 'floor-num' }, icon('plus', 12)), h('span', { class: 'floor-name' }, 'Novo andar'))
      : null
    // Many floors scroll inside the panel; the one you are on stays in view.
    const list = h('div', { class: 'floors-list' }, ...rows)
    const keep = this.floorsEl.querySelector('.floors-list')?.scrollTop ?? 0
    this.floorsEl.replaceChildren(h('div', { class: 'floors-head' }, 'Elevador'), list, ...(add ? [add] : []))
    list.scrollTop = keep
    list.querySelector('.floor-btn.on')?.scrollIntoView({ block: 'nearest' })
  }

  /** Redraws the limits and load card (also when usage or system numbers arrive). */
  renderInfo(): void {
    this.infoCard.renderInfo()
  }

  /** The ticket key an agent is working on; opens it on the board. */
  private ticketChip(agentId: string): HTMLElement | null {
    const t = this.state.ticketFor(agentId)
    if (!t) return null
    return h('button', {
      class: 'chip chip-ticket',
      title: `Trabalhando em ${t.key}: ${t.title}`,
      onclick: (e: Event) => {
        e.stopPropagation()
        this.actions.board(t.id)
      },
    }, t.key)
  }

  /** Project floor the agent works on, in the company color; click takes the elevator there. Nothing on the ground floor. */
  private floorChip(a: AgentSummary): HTMLElement | null {
    const n = this.state.floorOf(a)
    const p = this.state.settings.projects[n - 1]
    if (!p) return null
    return h('button', {
      class: 'chip chip-floor',
      style: `--floor:${p.brandColor ?? DEFAULT_BRAND}`,
      title: `Trabalhando no ${n}º andar: ${p.name} (${p.cwd})`,
      onclick: (e: Event) => {
        e.stopPropagation()
        this.actions.goFloor(n)
      },
    }, h('span', { class: 'chip-floor-num' }, String(n)), h('span', { class: 'chip-floor-name' }, p.name))
  }

  /** An agent of a paired computer: same row, no cost. What it waits for is answered here when this computer commands it. */
  private farRow(a: AgentSummary): HTMLElement {
    const peer = this.state.peerOf(a.id)!
    const { requests, results } = this.state.farItems(a.id)
    const waits = requests.length > 0 || a.status === 'waiting'
    const mine = requests.filter((r) => r.ask).length
    const activity = mine ? 'Esperando sua decisão' : waits ? `Espera resposta em ${peer.name}` : results.length ? 'Terminou' : a.activity
    const floor = this.state.floorOf(a)
    const name = this.state.floors[floor - 1]?.name
    const open = () => this.actions.openAgent(a.id)
    const row = h(
      'div',
      { class: `roster-row status-${a.status}${waits ? ' has-pending' : ''}`, role: 'listitem', tabindex: -1, 'data-focus-key': a.id, 'aria-label': `${a.name}, em ${peer.name}, ${STATUS_LABEL[a.status].toLowerCase()}: ${activity}`, onclick: open },
      portrait(a.look, 34),
      h(
        'div',
        { class: 'roster-main' },
        h('div', { class: 'roster-name' }, h('span', { class: `dot dot-${a.status}` }), h('span', { class: 'name' }, a.name), helpersChip(a, true), name ? h('span', { class: 'chip chip-peer', style: `--peer:${peer.color}` }, name) : null),
        h('div', { class: 'roster-activity' }, h('span', { class: 'roster-activity-text' }, activity)),
      ),
      h('div', { class: 'roster-side' }, mine ? h('span', { class: 'badge' }, String(mine)) : null, h('button', { class: 'icon-btn', title: 'Ver no mapa', onclick: (e: Event) => (e.stopPropagation(), this.actions.focusAgent(a.id)) }, icon('eye', 15))),
    )
    row.addEventListener('keydown', (e) => {
      if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      e.stopPropagation()
      open()
    })
    return row
  }

  private rosterRow(a: AgentSummary): HTMLElement {
    const items = this.state.itemsFor(a.id)
    const pending = items.permissions.length + items.results.length
    const activity = pending ? (items.permissions.length ? 'Esperando sua decisão' : 'Quer te entregar o resultado') : a.activity
    const row = h(
      'div',
      {
        class: `roster-row status-${a.status}${pending ? ' has-pending' : ''}`,
        role: 'listitem',
        tabindex: -1,
        'data-focus-key': a.id,
        'aria-label': `${a.name}, ${STATUS_LABEL[a.status].toLowerCase()}: ${activity}`,
        onclick: () => this.actions.openAgent(a.id),
      },
      portrait(a.look, 34),
      h(
        'div',
        { class: 'roster-main' },
        h(
          'div',
          { class: 'roster-name' },
          h('span', { class: `dot dot-${a.status}` }),
          h('span', { class: 'name' }, a.name),
          a.source === 'terminal' ? h('span', { class: 'chip chip-term' }, 'terminal') : null,
          helpersChip(a, true),
          this.floorChip(a),
          accountChip(this.state, a),
          this.ticketChip(a.id),
        ),
        h('div', { class: 'roster-activity' }, branchChip(a), h('span', { class: 'roster-activity-text' }, activity)),
        a.context
          ? h('div', { class: `ctx-mini ctx-${memoryLevel(a.context, warnTokens(this.state.settings))}`, title: `Contexto: ${a.context.percent}% · ${tokensLabel(a.context.used)}` }, h('div', { class: 'ctx-fill', style: `width:${Math.min(100, a.context.percent)}%` }))
          : null,
      ),
      h(
        'div',
        { class: 'roster-side' },
        pending ? h('span', { class: 'badge' }, String(pending)) : h('span', { class: 'roster-cost' }, formatCost(a.costUsd)),
        h('button', {
          class: 'icon-btn',
          title: 'Ver no mapa',
          onclick: (e: Event) => {
            e.stopPropagation()
            this.actions.focusAgent(a.id)
          },
        }, icon('eye', 15)),
      ),
    )
    row.addEventListener('keydown', (e) => {
      if (e.target !== row || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      e.stopPropagation()
      this.actions.openAgent(a.id)
    })
    return row
  }

  /** Bastidores from the keyboard (B). */
  openBackstage(): void {
    this.actions.backstage()
  }

  openResume(): void {
    this.actions.resume()
  }

  openAbout(): void {
    this.actions.about()
  }

  /** Shows the night button's state: the icon is what a click does next. */
  setNight(on: boolean): void {
    this.nightBtn.replaceChildren(icon(on ? 'sun' : 'moon', 16))
    this.nightBtn.title = on ? 'Acender as luzes (L)' : 'Apagar as luzes: modo noturno (L)'
    this.nightBtn.setAttribute('aria-pressed', String(on))
  }

  /** Opens or closes the inbox popover (dock button or I). */
  toggleInbox(): void {
    if (!this.inbox.classList.contains('hidden')) return this.hideInbox()
    this.inbox.classList.remove('hidden')
    this.inboxBtn.setAttribute('aria-expanded', 'true')
    this.renderInbox()
    // Focus on the first item, so ↓ and Enter work right away.
    const first = this.inbox.querySelector<HTMLElement>('.inbox-row')
    if (first) first.focus()
    else this.inbox.focus()
  }

  private hideInbox(): void {
    this.inbox.classList.add('hidden')
    this.inboxBtn.setAttribute('aria-expanded', 'false')
  }

  private renderInbox(): void {
    const rows: HTMLElement[] = []
    const nameOf = (id: string) => this.state.agents.get(id)
    for (const p of [...this.state.permissions.values()].sort((a, b) => a.createdAt - b.createdAt)) {
      const a = nameOf(p.agentId)
      if (!a) continue
      rows.push(
        h(
          'button',
          { class: 'inbox-row', 'data-focus-key': p.id, onclick: () => this.pick(p.agentId, p.id) },
          portrait(a.look, 30),
          h('div', { class: 'inbox-main' }, h('div', { class: 'inbox-name' }, a.name, h('span', { class: 'chip chip-wait' }, p.kind === 'question' ? 'pergunta' : p.kind === 'plan' ? 'plano' : 'permissão')), h('div', { class: 'inbox-text' }, p.title)),
          h('span', { class: 'inbox-time' }, timeAgo(p.createdAt)),
        ),
      )
    }
    for (const r of this.state.results.values()) {
      const a = nameOf(r.agentId)
      if (!a) continue
      rows.push(
        h(
          'button',
          { class: 'inbox-row', 'data-focus-key': r.id, onclick: () => this.pick(r.agentId, r.id) },
          portrait(a.look, 30),
          h('div', { class: 'inbox-main' }, h('div', { class: 'inbox-name' }, a.name, h('span', { class: r.isError ? 'chip chip-err' : 'chip chip-done' }, r.isError ? 'erro' : 'resultado')), h('div', { class: 'inbox-text' }, r.text.slice(0, 90))),
          h('span', { class: 'inbox-time' }, timeAgo(r.createdAt)),
        ),
      )
    }
    const far = this.state.paired.waiting()
    const farRow = (id: string, agentId: string, chip: HTMLElement, text: string, t: number) => {
      const a = this.state.person(agentId)
      const peer = this.state.peerOf(agentId)
      if (!a || !peer) return
      rows.push(
        h(
          'button',
          { class: 'inbox-row', 'data-focus-key': id, onclick: () => this.pickFar(agentId) },
          portrait(a.look, 30),
          h('div', { class: 'inbox-main' }, h('div', { class: 'inbox-name' }, a.name, chip, h('span', { class: 'chip chip-peer', style: `--peer:${peer.color}` }, peer.name)), h('div', { class: 'inbox-text' }, text)),
          h('span', { class: 'inbox-time' }, timeAgo(t)),
        ),
      )
    }
    for (const r of far.requests) farRow(r.id, r.agentId, h('span', { class: 'chip chip-wait' }, r.kind === 'question' ? 'pergunta' : r.kind === 'plan' ? 'plano' : 'permissão'), r.title, r.createdAt)
    for (const r of far.results) farRow(r.id, r.agentId, h('span', { class: r.isError ? 'chip chip-err' : 'chip chip-done' }, r.isError ? 'erro' : 'resultado'), r.text.slice(0, 90), r.createdAt)
    keepFocus(this.inbox, () =>
      this.inbox.replaceChildren(
        h('div', { class: 'inbox-head' }, 'Caixa de entrada'),
        ...(rows.length ? rows : [h('div', { class: 'inbox-empty' }, 'Nada pendente. Seus agentes estão trabalhando.')]),
      ),
    )
    const all = [...this.inbox.querySelectorAll<HTMLElement>('.inbox-row')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    rove(all, Math.max(0, at))
  }

  /** An item of a paired computer: its agent's window has everything to answer it. */
  private pickFar(agentId: string): void {
    if (this.inbox.contains(document.activeElement)) this.inboxBtn.focus()
    this.hideInbox()
    this.actions.openAgent(agentId)
  }

  private pick(agentId: string, itemId: string): void {
    // The card gives the focus back to the inbox button when it closes.
    if (this.inbox.contains(document.activeElement)) this.inboxBtn.focus()
    this.hideInbox()
    this.actions.openItem(agentId, itemId)
  }

  /**
   * A full screen (the CRM) may take the toasts into its own bar, so they never cover its
   * content; null gives them back to the corner of the office.
   */
  private toastHost: HTMLElement | null = null

  setToastHost(host: HTMLElement | null): void {
    this.toastHost = host
  }

  toast(text: string, kind: 'info' | 'ok' | 'err' = 'info'): void {
    const host = this.toastHost?.isConnected ? this.toastHost : null
    const el = h('div', { class: `toast toast-${kind}`, ...(host ? { title: text } : {}) }, text)
    // In a host only the newest shows: it sits in a row, not in a stack.
    if (host) host.replaceChildren(el)
    else this.toasts.append(el)
    setTimeout(() => el.classList.add('out'), host && kind === 'err' ? 7800 : 3800)
    setTimeout(() => el.remove(), host && kind === 'err' ? 8300 : 4300)
  }
}
