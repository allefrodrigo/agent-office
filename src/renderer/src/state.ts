import { fromPeerId, type FloorPeer, type FloorView } from '@shared/remote'
import { PairedOffices } from '@shared/remote-view'
import type { Account, AccountStatus, AgentResult, AgentSummary, BgProcess, BridgeStatus, LedgerToday, LogEntry, MacJob, MobileState, OfficeEvent, OfficeState, PermissionRequest, PlanUsage, QuitWait, RemoteLog, RemotePresence, RemoteRequest, RemoteResult, RemoteState, Routine, Settings, SquadInfo, SystemStats, Ticket } from '@shared/types'

type Listener = () => void

/** Same cap as the main process keeps per subagent. */
const SUB_LOG_KEEP = 500

/** Renderer-side mirror of the main process state, fed by office events. */
export class State {
  agents = new Map<string, AgentSummary>()
  permissions = new Map<string, PermissionRequest>()
  results = new Map<string, AgentResult>()
  logs = new Map<string, LogEntry[]>()
  /** Subagent logs already fetched, by `${agentId}/${subId}`. */
  subLogs = new Map<string, LogEntry[]>()
  tickets = new Map<string, Ticket>()
  settings: Settings
  bridge: BridgeStatus
  platform: string
  /** One per account. */
  usage: PlanUsage[]
  accounts: AccountStatus[]
  system: SystemStats | null
  squads: SquadInfo[]
  /** Today's spend from the cost book: it survives dismissals and zeroes at local midnight. */
  ledgerToday: LedgerToday
  /** Running on battery (the scene may be in Economia). */
  onBattery: boolean
  /** What the agents left running in the background (Bastidores). */
  backstage: BgProcess[]
  /** Scheduled tasks (the routines board on every floor). */
  routines: Routine[]
  /** The Mac's own scheduled jobs (launchd), beside the routines. */
  macJobs: MacJob[]
  /** The café corner holds the screen awake. */
  caffeineAwake: boolean
  /** Leaving once the agents finish (the "saindo" banner); null = staying. */
  quitWait: QuitWait | null = null
  /** Celular: on or off, the address and the phones. */
  mobile: MobileState
  /** What the paired computers show here, apart from everything above. */
  readonly paired: PairedOffices
  /** Where the player of each paired computer is, by Peer.id. */
  readonly visitors: Map<string, RemotePresence>
  private listeners = new Set<Listener>()
  private logListeners = new Set<(agentId: string, entry: LogEntry) => void>()
  private farLogListeners = new Set<(news: RemoteLog) => void>()
  private visitorListeners = new Set<(peerId: string, at: RemotePresence | null) => void>()
  private subLogListeners = new Set<(agentId: string, subId: string, entries: LogEntry[]) => void>()

  constructor(initial: OfficeState) {
    for (const a of initial.agents) this.agents.set(a.id, a)
    for (const p of initial.permissions) this.permissions.set(p.id, p)
    for (const r of initial.results) this.results.set(r.id, r)
    for (const t of initial.tickets) this.tickets.set(t.id, t)
    this.settings = initial.settings
    this.bridge = initial.bridge
    this.platform = initial.platform
    this.usage = initial.usage
    this.accounts = initial.accounts
    this.system = initial.system
    this.squads = initial.squads
    this.ledgerToday = initial.ledgerToday ?? { day: '', costByCwd: {}, agents: {} }
    this.onBattery = initial.onBattery ?? false
    this.backstage = initial.backstage ?? []
    this.routines = initial.routines ?? []
    this.macJobs = initial.macJobs ?? []
    this.caffeineAwake = initial.caffeineAwake ?? false
    this.paired = new PairedOffices(initial.remote, initial.offices)
    this.mobile = initial.mobile
    this.visitors = new Map(Object.entries(initial.visitors ?? {}))
  }

  onChange(cb: Listener): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  onLog(cb: (agentId: string, entry: LogEntry) => void): () => void {
    this.logListeners.add(cb)
    return () => this.logListeners.delete(cb)
  }

  onSubLog(cb: (agentId: string, subId: string, entries: LogEntry[]) => void): () => void {
    this.subLogListeners.add(cb)
    return () => this.subLogListeners.delete(cb)
  }

  /** News of the log this page follows on a paired computer (office.farWatch). */
  onFarLog(cb: (news: RemoteLog) => void): () => void {
    this.farLogListeners.add(cb)
    return () => this.farLogListeners.delete(cb)
  }

  /** The player of a paired computer moved, or left (null). */
  onVisitor(cb: (peerId: string, at: RemotePresence | null) => void): () => void {
    this.visitorListeners.add(cb)
    return () => this.visitorListeners.delete(cb)
  }

  account(id: string | undefined): Account | undefined {
    return this.settings.accounts.find((a) => a.id === id)
  }

  private changed(): void {
    for (const l of this.listeners) l()
  }

  apply(e: OfficeEvent): void {
    switch (e.type) {
      case 'agent:upsert':
        this.agents.set(e.agent.id, e.agent)
        break
      case 'agent:removed':
        this.agents.delete(e.agentId)
        this.logs.delete(e.agentId)
        for (const k of this.subLogs.keys()) if (k.startsWith(`${e.agentId}/`)) this.subLogs.delete(k)
        break
      case 'agent:log': {
        const log = this.logs.get(e.agentId)
        if (log) log.push(e.entry)
        for (const l of this.logListeners) l(e.agentId, e.entry)
        return
      }
      case 'agent:sublog': {
        for (const { subId, entries } of e.logs) {
          const log = this.subLogs.get(`${e.agentId}/${subId}`)
          if (log) {
            log.push(...entries)
            if (log.length > SUB_LOG_KEEP) log.splice(0, log.length - SUB_LOG_KEEP)
          }
          for (const l of this.subLogListeners) l(e.agentId, subId, entries)
        }
        return
      }
      // Several a second while someone walks: nothing but the map redraws.
      case 'remote:presence':
        if (e.presence) this.visitors.set(e.peerId, e.presence)
        else this.visitors.delete(e.peerId)
        for (const l of this.visitorListeners) l(e.peerId, e.presence)
        return
      case 'remote:log':
        for (const l of this.farLogListeners) l(e.log)
        return
      case 'remote:did':
        return
      case 'usage':
        this.usage = e.usage
        break
      case 'power':
        this.onBattery = e.onBattery
        break
      case 'backstage':
        this.backstage = e.processes
        break
      case 'accounts':
        this.accounts = e.accounts
        break
      case 'system':
        this.system = e.system
        break
      case 'permission:new':
        this.permissions.set(e.request.id, e.request)
        break
      case 'permission:resolved':
        this.permissions.delete(e.requestId)
        break
      case 'result:new':
        this.results.set(e.result.id, e.result)
        break
      case 'result:changes': {
        const r = this.results.get(e.resultId)
        if (r) this.results.set(r.id, { ...r, changes: e.changes })
        break
      }
      case 'result:acked':
        this.results.delete(e.resultId)
        break
      case 'bridge:status':
        this.bridge = e.status
        break
      case 'settings':
        this.settings = e.settings
        break
      case 'ticket:upsert':
        this.tickets.set(e.ticket.id, e.ticket)
        break
      case 'ticket:removed':
        this.tickets.delete(e.ticketId)
        break
      case 'squads':
        this.squads = e.squads
        break
      case 'ledger:today':
        this.ledgerToday = e.today
        break
      case 'routines':
        this.routines = e.routines
        break
      case 'caffeine':
        this.caffeineAwake = e.awake
        break
      case 'quit':
        this.quitWait = e.wait
        break
      case 'macJobs':
        this.macJobs = e.jobs
        break
      case 'mobile':
        this.mobile = e.mobile
        break
      case 'remote':
        this.paired.remote = e.remote
        break
      case 'remote:office':
        this.paired.patch(e.peerId, e.patch)
        break
    }
    this.changed()
  }

  async log(agentId: string): Promise<LogEntry[]> {
    let log = this.logs.get(agentId)
    if (!log) {
      log = await window.office.getLog(agentId)
      this.logs.set(agentId, log)
    }
    return log
  }

  /** The log of one subagent; fetched once, then kept up to date by agent:sublog. */
  async subLog(agentId: string, subId: string): Promise<LogEntry[]> {
    const key = `${agentId}/${subId}`
    let log = this.subLogs.get(key)
    if (!log) {
      log = await window.office.getSubagentLog(agentId, subId)
      this.subLogs.set(key, log)
    }
    return log
  }

  /** Pending items for an agent, permission requests first. */
  itemsFor(agentId: string): { permissions: PermissionRequest[]; results: AgentResult[] } {
    return {
      permissions: [...this.permissions.values()].filter((p) => p.agentId === agentId).sort((a, b) => a.createdAt - b.createdAt),
      results: [...this.results.values()].filter((r) => r.agentId === agentId),
    }
  }

  /** The ticket an agent is working on, if any. */
  ticketFor(agentId: string): Ticket | undefined {
    for (const t of this.tickets.values()) if (t.assignee?.id === agentId && t.status === 'doing') return t
    return undefined
  }

  get reviewCount(): number {
    let n = 0
    for (const t of this.tickets.values()) if (t.status === 'review') n++
    return n
  }

  /** Elevator floor an agent works on: 0 = ground floor, n = floors[n - 1]. */
  floorOf(a: AgentSummary): number {
    return a.project ? this.floors.findIndex((p) => p.id === a.project) + 1 : 0
  }

  // ---------- paired computers ----------

  /** The paired computers and how each connection goes. */
  get remote(): RemoteState {
    return this.paired.remote
  }

  /** Every floor the elevator serves above the ground: this computer's, then the paired computers'. */
  get floors(): FloorView[] {
    return this.paired.floors(this.settings.projects)
  }

  /** The computer an agent, a request or a floor is from; undefined = this one. */
  peerOf(id: string | undefined): FloorPeer | undefined {
    const from = id === undefined ? null : fromPeerId(id)
    return from ? this.paired.peer(from.peer) : undefined
  }

  /** Squads of this computer and of the paired ones. */
  get everySquad(): SquadInfo[] {
    return [...this.squads, ...this.paired.squads()]
  }

  /** An agent of this computer or of a paired one. */
  person(id: string): AgentSummary | undefined {
    return this.agents.get(id) ?? this.paired.person(id)
  }

  /** Everyone the map shows. Whatever counts, pays or answers uses `agents`. */
  *everyone(): Generator<AgentSummary> {
    yield* this.agents.values()
    yield* this.paired.agents()
  }

  /** What an agent of a paired computer waits for. Answered from here when a request brings its `ask`. */
  farItems(agentId: string): { requests: RemoteRequest[]; results: RemoteResult[] } {
    return this.paired.items(agentId)
  }

  get inboxCount(): number {
    const far = this.paired.waiting()
    return this.permissions.size + this.results.size + far.requests.length + far.results.length
  }
}
