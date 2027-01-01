import type { AttachmentInput, LogEntry, Look, OfficeEvent, PairingOffer, Peer, PeerPatch, RemoteOffice, RemotePatch, RemotePresence, RemoteState, TailnetDevice } from '@shared/types'
import { applyPatch, cleanCode, emptyOffice, fromPeerId, overcrowded, toPeerId, validCode, viewOffice, type OfficeSource } from '@shared/remote'
import { FAR_LIMITS, type FarCall, type FarReply } from '@shared/remote-calls'
import { carryFiles } from '../attachments'
import { log } from '../log'
import { attachmentsSchema } from '../validate'
import { pairWith, RemoteClient } from './client'
import { RemoteHost } from './host'
import { farCallSchema, farReplySchemas } from './schema'
import { NO_VAULT, type PeerRecord, type RemoteStore } from './store'
import { PEER_PORT, type Tailscale } from './tailscale'

/**
 * Escritórios pareados: the paired computers, who looks at whom, and the published port.
 * Without a pairing nothing here runs: no port, no timer, no `tailscale` process.
 */

/** With Tailscale down, publishing is tried again this often. */
const REPUBLISH_MS = 60_000
/** System notifications about one computer: at most this many in a minute. The rest is on its floors to see. */
const NOTICES = { n: 6, ms: 60_000 }
/**
 * After the page crashes, the other computers stay off the screen for `rest`: what they show
 * may be the reason. Again within `window`, and they wait for the player to ask.
 */
const CRASH = { rest: 60_000, window: 10 * 60_000 }

export interface RemoteDeps {
  store: RemoteStore
  tailscale: Tailscale
  /** The office right now; read only while a paired computer looks. */
  office(): OfficeSource
  broadcast(e: OfficeEvent): void
  /** An agent over there needs an answer or finished: a system notification. */
  notify(title: string, body: string): void
  /** Carries out what a paired computer asked here (commands.ts). Missing = it only looks. */
  run?(peer: PeerRecord & { id: string }, call: FarCall): Promise<unknown>
  /** An agent's log for a paired computer; null = not for it. */
  log?(peer: PeerRecord & { id: string }, agentId: string): LogEntry[] | null
  /** The player, as the other offices show them. */
  me?(): { name: string; look: Look }
  platform?: string
  /** Dev and tests: listen on this local port and skip Tailscale altogether. */
  direct?: { port: number; devices: TailnetDevice[] }
}

/** Where the page says the player is. `floor` may be of a paired computer. */
export type Standing = Omit<RemotePresence, 'name' | 'look'>

const parseFiles = (raw: unknown): AttachmentInput[] => {
  const files = attachmentsSchema.safeParse(raw)
  if (!files.success) throw new Error('Anexos inválidos. Tente anexar de novo.')
  return files.data
}

type Folder = { id: string; name: string; cwd: string }

export class RemoteDesk {
  private host: RemoteHost
  private clients = new Map<string, RemoteClient>()
  private offices = new Map<string, RemoteOffice>()
  /** Requests and results already told, by peer; the first patch of a run only fills it. */
  private told = new Map<string, Set<string>>()
  private retry: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()
  private pairing: AbortController | null = null
  private noticed = new Map<string, number[]>()
  /** This run's own port on the tailnet: `trying` while Tailscale works on it. */
  private port: 'none' | 'trying' | 'published' = 'none'
  /** The page crashed: nothing from the other computers goes to it for now. */
  private resting = false
  private rest: NodeJS.Timeout | null = null
  private crashedAt = 0
  /** When something from another computer last went to the page. */
  private shownAt = 0
  private closed = false
  private announced = ''
  /** Where the player stands, as the page last said. */
  private at: Standing | null = null
  /** The players of the paired computers: walking here (`guest`) or in their own office (`host`). */
  private players = new Map<string, { guest: RemotePresence | null; host: RemotePresence | null }>()
  /** The agent whose window is open, with its computer. */

  constructor(private d: RemoteDeps) {
    const platform = d.platform ?? process.platform
    this.host = new RemoteHost({
      store: d.store,
      view: (peer) => viewOffice(d.office(), peer.floors, peer.level),
      ...(d.run ? { run: d.run } : {}),
      ...(d.log ? { log: d.log } : {}),
      met: (peer, at) => this.met(peer, 'guest', at),
      ...(d.direct ? {} : { caller: (ip: string) => d.tailscale.mine(ip) }),
      platform,
      changed: () => {
        this.changed()
        // A code that ran out may have been the only reason for the open port.
        if (!this.closed && this.wanted !== this.host.listening) this.sync()
      },
      paired: () => this.sync(),
    })
  }

  private get awake(): ((address: string) => Promise<boolean>) | undefined {
    return this.d.direct ? undefined : (address) => this.d.tailscale.awake(address)
  }

  private get platform(): string {
    return this.d.platform ?? process.platform
  }

  // ---------- state ----------

  /** Asked only when the player opens the window: an office that never paired does not touch the system vault. */
  private vaultOk = true

  state(): RemoteState {
    const { store, tailscale, direct } = this.d
    return {
      name: store.name,
      paused: store.paused,
      vault: this.vaultOk,
      tailscale: direct ? { state: 'ready' } : tailscale.info,
      peers: store.peers().map(
        (p): Peer => ({
          id: p.id,
          name: p.name,
          platform: p.platform,
          pairedAt: p.pairedAt,
          level: p.level,
          floors: p.floors,
          watch: p.watch,
          link: this.clients.get(p.id)?.link ?? 'off',
          watching: this.host.watching(p.id),
        }),
      ),
      offer: this.host.offering(),
    }
  }

  officesNow(): Record<string, RemoteOffice> {
    return Object.fromEntries(this.offices)
  }

  /** Tells the page, once per real change. */
  private changed(): void {
    if (this.closed) return
    const remote = this.state()
    const key = JSON.stringify(remote)
    if (key === this.announced) return
    this.announced = key
    this.d.broadcast({ type: 'remote', remote })
  }

  // ---------- life ----------

  start(): void {
    if (!this.d.store.peers().length && !this.d.store.published) return
    this.sync()
  }

  /** Brings the connections and the port to what the settings say. */
  private sync(): void {
    if (this.closed) return
    const want = new Set(this.resting ? [] : this.d.store.peers().filter((p) => p.watch).map((p) => p.id))
    for (const [id, c] of [...this.clients]) {
      if (want.has(id)) continue
      this.clients.delete(id)
      c.stop()
    }
    for (const id of want) {
      if (this.clients.has(id)) continue
      const c = new RemoteClient(id, {
        store: this.d.store,
        platform: this.platform,
        awake: this.awake,
        patch: (peer, patch) => this.patch(peer, patch),
        changed: () => this.changed(),
        met: (peer, at) => this.met(peer, 'host', at && { ...at, floor: toPeerId(peer, at.floor) }),
        log: (peer, news) => this.d.broadcast({ type: 'remote:log', log: { ...news, agentId: toPeerId(peer, news.agentId) } }),
      })
      this.clients.set(id, c)
      c.follow(this.readAt(id))
      this.standIn(c)
      c.start()
    }
    this.queue = this.queue.then(() => this.door()).catch((err) => log.warn('Remoto: não consegui ajustar a porta:', err))
    this.changed()
  }

  /** Someone may come in: a code is on the screen, or a paired computer may look. */
  private get wanted(): boolean {
    return !this.closed && (this.host.pairing || (!this.d.store.paused && this.d.store.peers().some((p) => p.level !== 'off')))
  }

  /** Opens or closes the door. Runs one at a time (`queue`). */
  private async door(): Promise<void> {
    const { store, tailscale, direct } = this.d
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    if (!this.wanted) {
      this.host.stop()
      const p = store.published
      if (p && !direct) {
        if (await tailscale.unpublish(p.port, p.targets)) store.published = undefined
        else this.again()
      }
      this.port = 'none'
      return
    }
    const local = await this.host.start(direct?.port ?? 0)
    if (direct) return
    await tailscale.refresh()
    if (this.closed) return
    const before = store.published?.targets ?? []
    // Written before the port changes: if the app dies halfway, the next start knows both the old and the new are ours.
    const about = (target: string) => {
      this.port = 'trying'
      store.published = { port: PEER_PORT, targets: [...before.filter((t) => t !== target), target].slice(-20) }
    }
    const target = tailscale.info.state === 'ready' ? await tailscale.publish(PEER_PORT, local, before, about) : null
    // Closing already took care of the port, or left the note for the next start.
    if (this.closed) return
    this.port = target ? 'published' : 'none'
    if (!target) this.again()
    else if (before.join() !== target) store.published = { port: PEER_PORT, targets: [target] }
    this.changed()
  }

  /** Tailscale did not do it: later, once more. */
  private again(): void {
    if (this.closed) return
    this.retry = setTimeout(() => this.sync(), REPUBLISH_MS)
    this.retry.unref?.()
  }

  /**
   * The page crashed and is about to load again. What another computer shows may be what broke
   * it, so its floors stay out for a while; after a second time, until the player asks.
   */
  pageCrashed(now = Date.now()): void {
    // Nothing of theirs was on the screen, nor had just been: it was something else.
    if (this.closed || this.resting || (!this.offices.size && now - this.shownAt > CRASH.rest)) return
    const again = now - this.crashedAt < CRASH.window
    this.crashedAt = now
    log.warn(`Remoto: a janela caiu; os andares dos outros computadores ficam fora ${again ? 'até você pedir' : 'por um minuto'}`)
    this.resting = true
    if (this.rest) clearTimeout(this.rest)
    this.rest = again ? null : setTimeout(() => this.rested(), CRASH.rest)
    this.rest?.unref?.()
    this.sync()
  }

  private rested(): void {
    if (this.rest) clearTimeout(this.rest)
    this.rest = null
    this.resting = false
    this.sync()
  }

  /** The computer woke up, or the player asked. */
  wake(asked = false): void {
    if (!this.d.store.peers().length) return
    if (asked && this.resting) return this.rested()
    for (const c of this.clients.values()) c.now()
    this.sync()
  }

  /** On the way out: the port goes too, so nothing answers for a closed app. */
  stop(): void {
    if (this.closed) return
    const p = this.d.store.published
    this.closed = true
    for (const t of [this.retry, this.rest]) if (t) clearTimeout(t)
    this.pairing?.abort()
    for (const c of this.clients.values()) c.stop()
    this.host.stop()
    // Halfway, `serve` may still finish after this: the note stays, and the next start checks it.
    if (p && this.d.tailscale.unpublishNow(p.port, p.targets) && this.port !== 'trying') this.d.store.published = undefined
  }

  /** Every event of this office passes here; only the ones a paired computer could see wake the feed. */
  onEvent(e: OfficeEvent): void {
    switch (e.type) {
      case 'agent:log':
        return this.host.logged(e.agentId, e.entry)
      case 'result:changes':
      case 'agent:upsert':
      case 'agent:removed':
      case 'permission:new':
      case 'permission:resolved':
      case 'result:new':
      case 'result:acked':
      case 'settings':
      case 'squads':
        this.host.poke()
    }
  }

  // ---------- what the other computers show ----------

  private patch(peer: string, patch: RemotePatch | null): boolean {
    const office = patch && applyPatch(this.offices.get(peer) ?? emptyOffice(), patch)
    if (office && overcrowded(office)) return false
    if (office) {
      this.offices.set(peer, office)
      this.shownAt = Date.now()
    } else this.offices.delete(peer)
    if (this.closed) return true
    this.d.broadcast({ type: 'remote:office', peerId: peer, patch })
    if (office) this.tell(peer, office)
    return true
  }

  /** Notifications for what is new since this app opened. What was already waiting is on the floor to see. */
  private tell(peer: string, office: RemoteOffice): void {
    const told = this.told.get(peer)
    // Only what is still there: the list cannot grow forever.
    this.told.set(peer, new Set([...office.requests, ...office.results].map((r) => r.id)))
    if (!told) return
    const where = this.d.store.peer(peer)?.name ?? 'outro computador'
    const nameOf = (id: string) => office.agents.find((a) => a.id === id)?.name || 'Um agente'
    for (const r of office.requests) if (!told.has(r.id)) this.notify(peer, `${nameOf(r.agentId)}, em ${where}, espera uma resposta`, r.title)
    for (const r of office.results) if (!told.has(r.id)) this.notify(peer, `${nameOf(r.agentId)}, em ${where}, ${r.isError ? 'teve um problema' : 'terminou'}`, r.text.slice(0, 140))
  }

  private notify(peer: string, title: string, body: string): void {
    const now = Date.now()
    const recent = (this.noticed.get(peer) ?? []).filter((t) => now - t < NOTICES.ms)
    this.noticed.set(peer, recent)
    if (recent.length >= NOTICES.n) return
    recent.push(now)
    this.d.notify(title, body)
  }

  // ---------- orders, logs and players ----------

  /** An order of the page for an agent, a request, a result or a floor of a paired computer. */
  async call(method: unknown, raw: unknown): Promise<unknown> {
    const args = { ...(raw as Record<string, unknown> | null) }
    let peer = ''
    // Every id names its computer; the other side knows them without it.
    for (const k of ['agentId', 'requestId', 'resultId', 'floor']) {
      if (typeof args[k] !== 'string') continue
      const far = fromPeerId(args[k])
      if (!far) throw new Error('Isso não é de outro computador.')
      peer = far.peer
      args[k] = far.id
    }
    let bytes = 0
    if (args.files !== undefined) {
      const files = carryFiles(parseFiles(args.files), FAR_LIMITS.bytes)
      args.files = files
      bytes = files.reduce((n, f) => n + (f.dataBase64?.length ?? 0), 0)
    }
    const call = farCallSchema.safeParse({ method, args })
    if (!call.success) throw new Error('Não consegui montar esse pedido. Confira o que você escreveu.')
    const client = this.clients.get(peer)
    if (!client) throw new Error('Esse computador não está conectado agora.')
    const reply = farReplySchemas[call.data.method].safeParse(await client.ask(call.data, bytes))
    if (!reply.success) throw new Error('O outro computador respondeu algo que não entendi. Atualize os dois.')
    if (call.data.method !== 'hire') return reply.data
    const hired = reply.data as FarReply['hire']
    return { ...hired, agentId: toPeerId(peer, hired.agentId) }
  }

  /** The agent each page has open over there, the last one opened at the end. '' = the window; the others are of phones. */
  private reading = new Map<string, { peer: string; id: string }>()

  /** The window of an agent over there opened (its log comes as `remote:log`), or closed. */
  follow(agentId: string | null, page = ''): void {
    const was = this.reading.get(page)
    const far = agentId === null ? null : fromPeerId(agentId)
    this.reading.delete(page)
    if (far) this.reading.set(page, far)
    for (const peer of new Set([was?.peer, far?.peer])) if (peer) this.clients.get(peer)?.follow(this.readAt(peer))
  }

  /** A paired computer sends one log at a time: the last one opened; when that closes, the one before. */
  private readAt(peer: string): string | null {
    return [...this.reading.values()].findLast((r) => r.peer === peer)?.id ?? null
  }

  /** The player moved here, or to the floor of a paired computer. */
  stand(at: Standing | null): void {
    this.at = at
    const me = at && !fromPeerId(at.floor) ? this.dressed(at) : null
    this.host.stand(me)
    for (const c of this.clients.values()) this.standIn(c)
  }

  /** Only the computer whose floor it is hears where on it. */
  private standIn(c: RemoteClient): void {
    const far = this.at && fromPeerId(this.at.floor)
    c.stand(far?.peer === c.id && this.at ? this.dressed({ ...this.at, floor: far.id }) : null)
  }

  private dressed(at: Standing): RemotePresence | null {
    const me = this.d.me?.()
    return me ? { floor: at.floor, x: at.x, z: at.z, angle: at.angle, ...me } : null
  }

  /** The player of a paired computer was seen on one of the two sides; it is in one place only. */
  private met(peer: string, where: 'guest' | 'host', at: RemotePresence | null): void {
    const p = this.players.get(peer) ?? { guest: null, host: null }
    if (!at && !p[where]) return
    p[where] = at
    if (p.guest || p.host) this.players.set(peer, p)
    else this.players.delete(peer)
    if (!this.closed) this.d.broadcast({ type: 'remote:presence', peerId: peer, presence: p.guest ?? p.host })
  }

  /** Where each of them is, for a page that just loaded. */
  playersNow(): Record<string, RemotePresence> {
    return Object.fromEntries([...this.players].map(([id, p]) => [id, (p.guest ?? p.host)!]))
  }

  // ---------- what the player does ----------

  async refresh(): Promise<RemoteState> {
    this.vaultOk = this.d.store.vault()
    if (!this.d.direct) await this.d.tailscale.refresh()
    this.changed()
    return this.state()
  }

  async devices(): Promise<TailnetDevice[]> {
    if (this.d.direct) return this.d.direct.devices
    const list = await this.d.tailscale.refresh()
    this.changed()
    return list
  }

  /** Opens the door with a code. Fails with what to do when the port cannot be published. */
  async offer(): Promise<PairingOffer> {
    if (!this.d.store.vault()) throw new Error(NO_VAULT)
    this.d.store.me()
    this.host.offer()
    this.sync()
    await this.queue
    if (!this.d.direct && this.port !== 'published') {
      this.host.cancelOffer()
      const { state, error } = this.d.tailscale.info
      throw new Error(error ?? (state === 'missing' ? 'O Tailscale não está instalado neste computador.' : 'O Tailscale está desligado neste computador. Conecte e tente de novo.'))
    }
    const offer = this.host.offering()
    if (!offer) throw new Error('O código foi cancelado. Gere outro.')
    return offer
  }

  cancelOffer(): void {
    this.host.cancelOffer()
    this.sync()
  }

  accept(floors: string[], watch: boolean): void {
    if (!this.host.answer({ floors: this.floorsHere(floors), watch })) throw new Error('Esse computador desistiu ou o tempo acabou. Gere um código novo.')
  }

  async pair(address: string, typed: string, share: string[]): Promise<void> {
    const code = cleanCode(typed)
    if (!validCode(code)) throw new Error('O código tem 12 letras e números. Confira na tela do outro computador.')
    const target = (await this.devices()).find((x) => x.address === address)
    if (!target) throw new Error('Esse computador não está mais na sua rede do Tailscale.')
    if (!this.d.store.vault()) throw new Error(NO_VAULT)
    this.pairing?.abort()
    const job = (this.pairing = new AbortController())
    try {
      const direct = this.d.direct
      const id = await pairWith(
        { store: this.d.store, platform: this.platform, awake: this.awake },
        // dev: the "address" of a direct device is host:port
        direct ? { address: address.split(':')[0], port: Number(address.split(':')[1]) } : { address, port: PEER_PORT },
        code,
        { floors: this.floorsHere(share), port: direct?.port ?? PEER_PORT },
        job.signal,
      )
      // Paired again: the old line may still use the old settings.
      this.clients.get(id)?.stop()
      this.clients.delete(id)
      this.sync()
    } finally {
      if (this.pairing === job) this.pairing = null
    }
  }

  private floorsHere(ids: string[]): string[] {
    return this.d.store.floorsOf(ids, this.d.office().projects)
  }

  update(id: string, patch: PeerPatch): void {
    if (!this.d.store.peer(id)) throw new Error('Esse computador não está mais pareado.')
    this.d.store.update(id, { ...patch, ...(patch.floors ? { floors: this.floorsHere(patch.floors) } : {}) })
    if (patch.level === 'off') this.host.drop(id)
    else this.host.poke()
    this.sync()
  }

  /**
   * WARNING: a paired computer sees a floor by its id, wherever the floor points to. What they may see
   * is chosen in front of this computer, so a floor whose folder was changed from a phone stops showing
   * there. Call it before the new folders are in place. Returns the names of the floors that left.
   */
  moved(before: readonly Folder[], after: readonly Folder[]): string[] {
    const was = new Map(before.map((p) => [p.id, p.cwd]))
    const ids = new Set(after.filter((p) => was.get(p.id) !== p.cwd).map((p) => p.id))
    const left = new Set<string>()
    for (const peer of this.d.store.peers()) {
      const gone = peer.floors.filter((f) => ids.has(f))
      if (!gone.length) continue
      gone.forEach((f) => left.add(f))
      this.d.store.update(peer.id, { floors: peer.floors.filter((f) => !ids.has(f)) })
    }
    if (!left.size) return []
    log.info(`Remoto: ${left.size} andar(es) mudaram de pasta pelo celular e saíram dos computadores pareados`)
    this.host.poke()
    this.changed()
    return after.filter((p) => left.has(p.id)).map((p) => p.name)
  }

  forget(id: string): void {
    this.d.store.remove(id)
    this.host.drop(id)
    this.told.delete(id)
    this.noticed.delete(id)
    this.sync()
  }

  pause(on: boolean): void {
    this.d.store.paused = on
    // Now, not when Tailscale answers: the port may even stay open for a code on the screen.
    if (on) this.host.dismiss()
    this.sync()
  }

  rename(name: string): void {
    this.d.store.name = name
    this.changed()
  }
}
