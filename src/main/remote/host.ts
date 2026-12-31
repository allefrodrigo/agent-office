import { randomInt } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { CODE_ALPHABET, CODE_LENGTH, diffOffice } from '@shared/remote'
import type { PairingOffer, RemoteOffice } from '@shared/types'
import { log } from '../log'
import { guestAuthSchema, guestMessageSchema, pairAuthSchema } from './schema'
import type { PeerRecord, RemoteStore } from './store'
import type { Who } from './tailscale'
import { codeKey, codeProof, greet, GUEST_LIMIT, HANDSHAKE_MS, prove, proven, sameProof, Wire, WireFault, type Identity, type Session } from './wire'

/**
 * The doorman of a paired office. Listens on 127.0.0.1 only; the tailnet reaches it through
 * `tailscale serve`. A caller gets nothing but a throwaway key until it proves, with its own
 * key, that it is a paired computer. Then it gets the floors the player chose, and only news
 * about them.
 */

export const OFFER_MS = 5 * 60_000
export const OFFER_TRIES = 5
/** How long the "yes" may take once the right code was typed. */
const ANSWER_MS = 3 * 60_000
/** News go out together, this long after the first one. */
const FLUSH_MS = 80
export const PING_MS = 15_000
/** Two pings missed and some slack. */
export const SILENCE_MS = 40_000
/** Callers that did not prove anything yet: all together, and from one computer. */
const MAX_STRANGERS = 8
const MAX_PER_CALLER = 2
/** Callers whose address has not arrived. It comes first thing through Tailscale, so only a program on this computer waits here. */
const MAX_NAMELESS = 32
/** Computers whose owner is looked up while one code is on the screen. */
const MAX_LOOKUPS = 16
/** A guest with this much still to read gets no more news; after a minute like that, it is out. */
const BACKLOG = { bytes: 1024 * 1024, ms: 60_000 }
/** A guest only pings: more than this in a window is not a guest. */
const MAX_MESSAGES = { n: 60, ms: 10_000 }

const PROXY_V2 = Buffer.from('0d0a0d0a000d0a515549540a', 'hex')

/**
 * The PROXY v2 header Tailscale puts first: who called. null = there is none; undefined =
 * more bytes to come. A program on this computer can write any address here, so it is only
 * ever a reason to refuse (ADR 0024).
 */
export function proxyHeader(b: Buffer): { ip: string; size: number } | null | undefined {
  const start = b.subarray(0, PROXY_V2.length)
  if (!PROXY_V2.subarray(0, start.length).equals(start)) return null
  if (b.length < 16) return undefined
  const size = 16 + b.readUInt16BE(14)
  if (size > 1_024) return null
  if (b.length < size) return undefined
  const family = b[13] >> 4
  if (family === 1 && size >= 28) return { ip: [...b.subarray(16, 20)].join('.'), size }
  if (family === 2 && size >= 52) return { ip: (b.subarray(16, 32).toString('hex').match(/.{4}/g) ?? []).join(':'), size }
  return null
}

export interface HostDeps {
  store: RemoteStore
  /** The office as this computer may see it. */
  view(peer: PeerRecord): RemoteOffice
  /** The caller's device when it belongs to the player, null when not, undefined when Tailscale did not say. Missing = no Tailscale in front (tests, dev). */
  caller?(ip: string): Promise<Who | null | undefined>
  platform: string
  /** Someone came in or left, or a code was used. */
  changed(): void
  /** A new pairing was saved. */
  paired?(): void
  now?(): number
}

interface Guest {
  peer: string
  wire: Wire
  ready: boolean
  sent: RemoteOffice | null
  /** Since when it has too much to read (ms). */
  behind?: number
}

interface Caller {
  ip?: string
  /** It proved the key or the code; what is missing is up to this side. */
  proven?: boolean
}

/** The player's yes: the floors it may see, and whether its own floors show up here. */
export interface PairingAnswer {
  floors: string[]
  watch: boolean
}

interface OpenOffer extends PairingOffer {
  tries: number
  answer?: (a: PairingAnswer | null) => void
  /** Who called with this code on the screen, by address: `tailscale` runs once for each. */
  callers: Map<string, Promise<Who | null | undefined>>
}

export class RemoteHost {
  private server: Server | null = null
  private guests = new Set<Guest>()
  /** Oldest first. */
  private strangers = new Map<Wire, Caller>()
  private flushing: NodeJS.Timeout | null = null
  private pings: NodeJS.Timeout | null = null
  private open: OpenOffer | null = null
  /** Pairings accepted and still being written down on both sides. */
  private settling = 0
  private offerTimer: NodeJS.Timeout | null = null

  constructor(private d: HostDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** A code is on the screen or a pairing is ending: the door has to stay open. */
  get pairing(): boolean {
    return !!this.open || this.settling > 0
  }

  get listening(): boolean {
    return !!this.server
  }

  /** Resolves with the local port. `port` is for dev; 0 lets the system pick. */
  start(port = 0): Promise<number> {
    if (this.server) return Promise.resolve((this.server.address() as { port: number }).port)
    const server = createServer((s) => void this.greetCaller(s))
    this.server = server
    return new Promise((resolve, reject) => {
      server.once('error', (err) => {
        this.server = null
        reject(err)
      })
      server.listen(port, '127.0.0.1', () => {
        server.on('error', (err) => log.warn('Remoto: erro na porta do escritório:', err))
        resolve((server.address() as { port: number }).port)
      })
    })
  }

  /** Everyone out, the door closed. */
  stop(): void {
    this.cancelOffer()
    for (const g of [...this.guests]) g.wire.sendLast({ t: 'bye' })
    for (const w of [...this.strangers.keys()]) if (!w.leaving) w.close()
    this.server?.close()
    this.server = null
    if (this.flushing) clearTimeout(this.flushing)
    this.flushing = null
  }

  watching(peer: string): boolean {
    return [...this.guests].some((g) => g.peer === peer)
  }

  /** The pairing or what it may see changed: an open connection starts over (or does not come back). */
  drop(peer: string): void {
    for (const g of [...this.guests]) if (g.peer === peer) g.wire.sendLast({ t: 'bye', gone: true })
  }

  /** Paused: whoever is looking leaves now, before the port closes. */
  dismiss(): void {
    for (const g of [...this.guests]) g.wire.sendLast({ t: 'bye' })
  }

  // ---------- the code ----------

  offer(): PairingOffer {
    this.cancelOffer()
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
    this.open = { code, until: this.now() + OFFER_MS, tries: OFFER_TRIES, callers: new Map() }
    this.offerTimer = setTimeout(() => this.cancelOffer(), OFFER_MS)
    this.offerTimer.unref?.()
    this.d.changed()
    return this.offering()!
  }

  offering(): PairingOffer | null {
    const o = this.open
    return o ? { code: o.code, until: o.until, ...(o.guest ? { guest: o.guest } : {}) } : null
  }

  /** The player's answer to whoever typed the code; null = no. */
  answer(a: PairingAnswer | null): boolean {
    const say = this.open?.answer
    if (!say) return false
    say(a)
    return true
  }

  cancelOffer(): void {
    const o = this.open
    if (!o) return
    this.open = null
    if (this.offerTimer) clearTimeout(this.offerTimer)
    this.offerTimer = null
    o.answer?.(null)
    this.d.changed()
  }

  // ---------- callers ----------

  private async greetCaller(socket: Socket): Promise<void> {
    const caller: Caller = {}
    // Two lines at the door, so one that never says who it is cannot push out one that did.
    if (!this.room(caller, this.d.caller ? MAX_NAMELESS : MAX_STRANGERS, (c) => !c.ip)) return void socket.destroy()
    const wire = new Wire(socket)
    this.strangers.set(wire, caller)
    wire.onClose(() => this.strangers.delete(wire))
    try {
      const ip = this.d.caller ? await this.proxied(wire) : null
      if (ip) {
        caller.ip = ip
        // One computer cannot take every place and keep the others out.
        if (!this.room(caller, MAX_PER_CALLER, (c) => c.ip === ip) || !this.room(caller, MAX_STRANGERS, (c) => !!c.ip)) throw new WireFault('identity')
      }
      const session = await greet(wire, 'host')
      if (session.mode === 'pair') await this.pair(wire, session, ip)
      else await this.admit(wire, session, ip)
    } catch (err) {
      if (!(err instanceof WireFault)) log.warn('Remoto: um pedido de conexão falhou:', err)
      wire.close()
    }
  }

  /** Room for one more in a line of `max`: when it is full, whoever waits the longest without proving anything leaves. */
  private room(me: Caller, max: number, line: (c: Caller) => boolean): boolean {
    const others = [...this.strangers].filter(([, c]) => c !== me && line(c))
    if (others.length < max) return true
    const oldest = others.find(([, c]) => !c.proven)
    oldest?.[0].close()
    return !!oldest
  }

  /** Reads the PROXY header off the front of the line. Without it the call did not come from Tailscale. */
  private async proxied(wire: Wire): Promise<string> {
    const head = await wire.prefix(proxyHeader, HANDSHAKE_MS)
    if (!head) throw new WireFault('identity')
    return head.ip
  }

  /** null = refuse. Runs `tailscale`, so a caller has to earn it: a paired key, or a code on the screen (once per address). */
  private async who(ip: string | null): Promise<Who | null | undefined> {
    if (!this.d.caller) return { name: '', userId: 0, tagged: false }
    return ip ? this.d.caller(ip) : null
  }

  private async admit(wire: Wire, session: Session, ip: string | null): Promise<void> {
    const msg = guestAuthSchema.safeParse(await wire.nextMessage(HANDSHAKE_MS))
    if (!msg.success || !proven(session, 'guest', msg.data)) throw new WireFault('identity')
    const known = this.d.store.peers().find((p) => sameProof(p.key, msg.data.key))
    // A stranger is not even told that it is one.
    if (!known) throw new WireFault('identity')
    this.proved(wire)
    if (!(await this.who(ip))) {
      log.warn('Remoto: recusei um computador pareado que chamou de outra conta do Tailscale')
      throw new WireFault('identity')
    }
    const me = this.d.store.me()
    // Read again: the player may have undone the pairing meanwhile.
    const peer = this.d.store.peer(known.id)
    const ok = !!peer && peer.level !== 'off' && !this.d.store.paused
    const hello = { ...prove(session, 'host', me), name: this.d.store.name, platform: this.d.platform, ok }
    if (!ok) return wire.sendLast(hello)
    if (msg.data.name !== peer.name || msg.data.platform !== peer.platform) this.d.store.update(peer.id, { name: msg.data.name, platform: msg.data.platform })
    wire.limit = GUEST_LIMIT
    this.strangers.delete(wire)
    const guest: Guest = { peer: peer.id, wire, ready: false, sent: null }
    // The same computer again: its old line is a leftover of a dropped network.
    for (const g of [...this.guests]) if (g.peer === peer.id) g.wire.close()
    this.guests.add(guest)
    wire.onClose(() => {
      this.guests.delete(guest)
      log.info(`Remoto: ${peer.id.slice(0, 6)} deixou de ver este escritório`)
      this.d.changed()
    })
    log.info(`Remoto: ${peer.id.slice(0, 6)} está vendo este escritório`)
    let count = 0
    let since = this.now()
    wire.listen((raw) => {
      if (this.now() - since > MAX_MESSAGES.ms) {
        since = this.now()
        count = 0
      }
      const m = guestMessageSchema.safeParse(raw)
      if (!m.success || ++count > MAX_MESSAGES.n) return wire.close()
      if (m.data.t === 'ready' && !guest.ready) {
        guest.ready = true
        this.flush()
      }
    })
    wire.send(hello)
    this.keepAlive()
    this.d.changed()
  }

  private proved(wire: Wire): void {
    const c = this.strangers.get(wire)
    if (c) c.proven = true
  }

  /** Whose computer is typing the code. Someone else's never gets to spend a try. */
  private async typist(offer: OpenOffer, ip: string | null): Promise<Who | null | undefined> {
    const key = ip ?? ''
    const known = offer.callers.get(key)
    if (known) return known
    // Full: the oldest is asked again if it comes back. Refusing would lock out the right computer.
    if (offer.callers.size >= MAX_LOOKUPS) offer.callers.delete(offer.callers.keys().next().value!)
    const asked = this.who(ip)
    offer.callers.set(key, asked)
    const who = await asked
    // No answer is not a no.
    if (who === undefined && offer.callers.get(key) === asked) offer.callers.delete(key)
    return who
  }

  private async pair(wire: Wire, session: Session, ip: string | null): Promise<void> {
    const offer = this.open
    // One guest at a time, and only while the code is on the screen.
    if (!offer || offer.guest || offer.tries <= 0 || this.now() > offer.until) throw new WireFault('code')
    const msg = pairAuthSchema.safeParse(await wire.nextMessage(HANDSHAKE_MS))
    if (!msg.success || !proven(session, 'guest', msg.data)) throw new WireFault('identity')
    const who = await this.typist(offer, ip)
    if (!who) throw new WireFault('identity')
    // Counted before the slow part, so guesses in parallel cannot pass the limit.
    if (this.open !== offer || offer.guest || offer.tries-- <= 0) throw new WireFault('code')
    const key = await codeKey(session, offer.code)
    if (!sameProof(codeProof(session, 'guest', msg.data.key, key), msg.data.code)) {
      wire.sendLast({ t: 'no' })
      if (offer.tries <= 0 && this.open === offer) {
        log.warn('Remoto: código de pareamento errado vezes demais; o código foi cancelado')
        this.cancelOffer()
      }
      return
    }
    const me = this.d.store.me()
    if (sameProof(me.publicKey, msg.data.key)) throw new WireFault('identity')
    if (this.open !== offer || offer.guest) throw new WireFault('code')
    this.proved(wire)
    offer.guest = { name: msg.data.name, platform: msg.data.platform, share: msg.data.share, ...(who.name ? { device: who.name } : {}) }
    if (this.offerTimer) clearTimeout(this.offerTimer)
    wire.send({ t: 'wait' })
    const answer = await new Promise<PairingAnswer | null>((resolve) => {
      offer.answer = resolve
      const timer = setTimeout(() => resolve(null), ANSWER_MS)
      timer.unref?.()
      wire.onClose(() => resolve(null))
      this.d.changed()
    })
    this.settling++
    try {
      if (this.open === offer) {
        offer.answer = undefined
        this.cancelOffer()
      }
      if (!answer) return wire.sendLast({ t: 'no' })
      await this.settle(wire, session, me, key, { ...msg.data, address: ip ?? '127.0.0.1' }, answer)
    } finally {
      this.settling--
      this.d.changed()
    }
  }

  /** The player said yes: this side proves itself too, and keeps the pairing once the other side has it. */
  private async settle(wire: Wire, session: Session, me: Identity, key: Buffer, guest: { key: string; name: string; platform: string; port: number; share: boolean; address: string }, answer: PairingAnswer): Promise<void> {
    wire.send({ t: 'yes', ...prove(session, 'host', me), code: codeProof(session, 'host', me.publicKey, key), name: this.d.store.name, platform: this.d.platform })
    const done = guestMessageSchema.safeParse(await wire.nextMessage(HANDSHAKE_MS))
    if (!done.success) throw new WireFault('protocol')
    const id = this.d.store.add({ key: Buffer.from(guest.key, 'base64').toString('base64'), name: guest.name, platform: guest.platform, address: guest.address, port: guest.port, pairedAt: this.now(), level: 'view', floors: answer.floors, watch: guest.share && answer.watch })
    log.info(`Remoto: pareado com ${id.slice(0, 6)}`)
    wire.sendLast({ t: 'wait' })
    this.d.paired?.()
  }

  // ---------- news ----------

  /** Something in the office may have changed. Costs nothing while nobody is looking. */
  poke(): void {
    if (this.flushing || !this.guests.size) return
    this.flushing = setTimeout(() => {
      this.flushing = null
      this.flush()
    }, FLUSH_MS)
  }

  private flush(): void {
    for (const g of this.guests) {
      if (!g.ready) continue
      const peer = this.d.store.peer(g.peer)
      const gone = !peer || peer.level === 'off'
      if (gone || this.d.store.paused) {
        g.wire.sendLast({ t: 'bye', ...(gone ? { gone } : {}) })
        continue
      }
      // It does not read: what it missed goes in one message once it does.
      if (g.wire.backlog > BACKLOG.bytes) {
        if (!g.behind) {
          g.behind = Date.now()
          g.wire.socket.once('drain', () => {
            g.behind = undefined
            this.poke()
          })
        }
        continue
      }
      const next = this.d.view(peer)
      const patch = diffOffice(g.sent, next)
      if (!patch) continue
      g.sent = next
      g.wire.send({ t: 'patch', patch })
    }
  }

  /** Runs only while someone is connected. */
  private keepAlive(): void {
    this.pings ??= setInterval(() => {
      if (!this.guests.size) {
        clearInterval(this.pings!)
        this.pings = null
        return
      }
      for (const g of [...this.guests]) {
        if (Date.now() - g.wire.heardAt > SILENCE_MS || (g.behind && Date.now() - g.behind > BACKLOG.ms)) g.wire.close()
        else g.wire.send({ t: 'ping' })
      }
    }, PING_MS)
    this.pings.unref?.()
  }
}
