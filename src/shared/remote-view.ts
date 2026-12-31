import { applyPatch, emptyOffice, fromPeerId, PEER_COLORS, peerFloors, type FloorPeer, type FloorView } from './remote'
import { allows } from './remote-calls'
import type { AgentSummary, ProjectFloor, RemoteLevel, RemoteOffice, RemotePatch, RemoteRequest, RemoteResult, RemoteState, SquadInfo } from './types'

/**
 * What the paired computers show here, as the page keeps it. It lives apart from the page's own
 * agents, permissions and results: nothing that adds up money, fills the inbox or answers a
 * request can reach it by accident.
 */
export class PairedOffices {
  private offices: Map<string, RemoteOffice>
  /** The agents of every office, by id. */
  private people = new Map<string, AgentSummary>()
  private cache: { projects: ProjectFloor[]; floors: FloorView[] } | null = null

  constructor(
    private state: RemoteState,
    offices: Record<string, RemoteOffice>,
  ) {
    this.offices = new Map(Object.entries(offices))
    this.read()
  }

  /** The paired computers and how each connection goes. */
  get remote(): RemoteState {
    return this.state
  }

  set remote(next: RemoteState) {
    this.state = next
    // Undone here: its agents have no floor left to stand on.
    for (const id of [...this.offices.keys()]) if (!next.peers.some((p) => p.id === id)) this.offices.delete(id)
    this.read()
  }

  /** News of a computer; null = its office leaves the screen. */
  patch(peerId: string, patch: RemotePatch | null): void {
    if (patch) this.offices.set(peerId, applyPatch(this.offices.get(peerId) ?? emptyOffice(), patch))
    else this.offices.delete(peerId)
    this.read()
  }

  private read(): void {
    this.cache = null
    this.people.clear()
    for (const o of this.offices.values()) for (const a of o.agents) this.people.set(a.id, a)
  }

  /** This computer's floors, then each paired computer's. */
  floors(projects: ProjectFloor[]): FloorView[] {
    if (this.cache?.projects !== projects) {
      this.cache = { projects, floors: [...projects, ...this.state.peers.flatMap((p) => peerFloors(this.peer(p.id)!, this.offices.get(p.id) ?? emptyOffice()))] }
    }
    return this.cache.floors
  }

  /** A paired computer as the screen shows it: name, color and whether it answers now. */
  peer(id: string): FloorPeer | undefined {
    const i = this.state.peers.findIndex((p) => p.id === id)
    const p = this.state.peers[i]
    return p && { id, name: p.name, color: PEER_COLORS[i % PEER_COLORS.length], online: p.link === 'online' }
  }

  person(id: string): AgentSummary | undefined {
    return this.people.get(id)
  }

  agents(): Iterable<AgentSummary> {
    return this.people.values()
  }

  /** What this computer may do over there now. With the line down, nothing. */
  level(peerId: string): RemoteLevel {
    return this.peer(peerId)?.online ? (this.offices.get(peerId)?.level ?? 'view') : 'off'
  }

  /** The agent takes orders from here, whatever the level: not a bot, nor one that runs without asking. */
  listens(agentId: string): boolean {
    return !this.offices.get(fromPeerId(agentId)?.peer ?? '')?.closed.includes(agentId)
  }

  /** What waits for the player on the computers they command: requests to answer and results to read. */
  waiting(): { requests: RemoteRequest[]; results: RemoteResult[] } {
    const mine = this.state.peers.filter((p) => allows(this.level(p.id), 'command')).map((p) => this.offices.get(p.id)!)
    return { requests: mine.flatMap((o) => o.requests.filter((r) => r.ask)), results: mine.flatMap((o) => o.results.filter((r) => !o.closed.includes(r.agentId))) }
  }

  agentsOf(peerId: string): AgentSummary[] {
    return this.offices.get(peerId)?.agents ?? []
  }

  /** Their `cwd` is the floor's id. */
  squads(): SquadInfo[] {
    return [...this.offices.values()].flatMap((o) => o.squads)
  }

  /** What an agent over there waits for, to show; it is answered on its own computer. */
  items(agentId: string): { requests: RemoteRequest[]; results: RemoteResult[] } {
    const office = this.offices.get(fromPeerId(agentId)?.peer ?? '')
    const own = <T extends { agentId: string }>(list: T[] | undefined) => (list ?? []).filter((x) => x.agentId === agentId)
    return { requests: own(office?.requests), results: own(office?.results) }
  }
}
