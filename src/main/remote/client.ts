import { connect } from 'node:net'
import { prefixPatch } from '@shared/remote'
import type { PeerLink, RemotePatch } from '@shared/types'
import { log } from '../log'
import { PING_MS, SILENCE_MS } from './host'
import { hostAuthSchema, hostMessageSchema, pairReplySchema } from './schema'
import type { PeerRecord, RemoteStore } from './store'
import { codeKey, codeProof, greet, HANDSHAKE_MS, HOST_LIMIT, prove, proven, sameProof, Wire, WireFault, type Session } from './wire'

/** This office looking at another one. It only reads: nothing here can ask the other side to do anything. */

const CONNECT_MS = 8_000
const RETRY_MS = { first: 1_000, max: 60_000 }
/** A line that lasts this long was a good one: the next try after it is a quick one again. */
const STEADY_MS = 10_000
/**
 * What a paired computer may make this one work: each message costs 1 plus its size. News go
 * out at most every 80 ms, so an honest office stays far below; the pool covers a network
 * that held everything back and let it go at once.
 */
const WORK = { pool: 1_500, perSecond: 25, bytes: 32 * 1024 }
/** After this long without the connection, what was on screen is too old to show as current. */
export const STALE_MS = 20_000

type Failure = Exclude<PeerLink, 'off' | 'connecting' | 'online'>

class Unreachable extends Error {
  constructor(readonly link: Failure) {
    super(link)
  }
}

/** A line to a paired computer's port, or why there is none. */
function dial(address: string, port: number): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Unreachable('offline'))
    }, CONNECT_MS)
    socket.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      // Refused = the computer is there, the port is not published.
      reject(new Unreachable(err.code === 'ECONNREFUSED' ? 'closed' : 'offline'))
    })
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.removeAllListeners('error')
      resolve(new Wire(socket))
    })
  })
}

async function greetHost(wire: Wire, mode: 'open' | 'pair'): Promise<Session> {
  try {
    return await greet(wire, 'guest', mode)
  } catch (err) {
    // Tailscale took the call and nobody answered behind it: the app is closed over there.
    if (err instanceof WireFault && err.kind === 'version') throw new Unreachable('outdated')
    throw new Unreachable(err instanceof WireFault && err.kind === 'timeout' ? 'offline' : 'closed')
  }
}

/**
 * Nobody answered. Windows drops a call to a port that is not published instead of refusing it,
 * so a closed app looks like a computer that is off: Tailscale tells one from the other.
 */
async function whyNot(link: Failure, address: string, awake: ClientDeps['awake']): Promise<Failure> {
  return link === 'offline' && (await awake?.(address)) ? 'closed' : link
}

export interface ClientDeps {
  store: RemoteStore
  platform: string
  /** The computer is on, whether or not the app there answers. Missing = nobody to ask (tests, dev). */
  awake?(address: string): Promise<boolean>
  /** An already prefixed patch; null = what was shown is too old, or not ours to see any more. False = it broke a limit. */
  patch(peer: string, patch: RemotePatch | null): boolean
  changed(): void
}

export class RemoteClient {
  link: PeerLink = 'connecting'
  private wire: Wire | null = null
  private retry: NodeJS.Timeout | null = null
  private stale: NodeJS.Timeout | null = null
  private ping: NodeJS.Timeout | null = null
  private wait: number = RETRY_MS.first
  private trying = false
  private stopped = false
  private shown = false
  private since = 0
  /** It said goodbye: closed = paused or closing; denied = it does not show anything to this computer any more. */
  private bye: 'closed' | 'denied' | null = null
  private work: number = WORK.pool
  private workAt = Date.now()

  constructor(
    readonly id: string,
    private d: ClientDeps,
  ) {}

  start(): void {
    void this.attempt()
  }

  stop(): void {
    this.stopped = true
    this.clearTimers()
    this.wire?.close()
    this.wire = null
    if (this.shown) this.d.patch(this.id, null)
  }

  /** Woke up, or the player asked: do not wait for the next try. */
  now(): void {
    if (this.link === 'online' || this.trying || this.stopped) return
    this.wait = RETRY_MS.first
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    void this.attempt()
  }

  private clearTimers(): void {
    for (const t of [this.retry, this.stale, this.ping]) if (t) clearTimeout(t)
    this.retry = this.stale = this.ping = null
  }

  private setLink(link: PeerLink): void {
    if (link === this.link) return
    this.link = link
    log.info(`Remoto: ${this.id.slice(0, 6)} ${link}`)
    this.d.changed()
  }

  private async attempt(): Promise<void> {
    const peer = this.d.store.peer(this.id)
    if (!peer || this.stopped || this.trying) return
    this.trying = true
    let wire: Wire | null = null
    try {
      wire = await dial(peer.address, peer.port)
      await this.enter(wire, peer)
    } catch (err) {
      wire?.close()
      const link = await whyNot(err instanceof Unreachable ? err.link : 'offline', peer.address, this.d.awake)
      this.trying = false
      if (!this.stopped) this.lost(link)
      return
    }
    this.trying = false
  }

  private async enter(wire: Wire, peer: PeerRecord): Promise<void> {
    const session = await greetHost(wire, 'open')
    wire.send({ ...prove(session, 'guest', this.d.store.me()), name: this.d.store.name, platform: this.d.platform })
    let raw: unknown
    try {
      raw = await wire.nextMessage(HANDSHAKE_MS)
    } catch {
      // It answered until it saw who was calling: this pairing is gone over there.
      throw new Unreachable('denied')
    }
    const hello = hostAuthSchema.safeParse(raw)
    if (!hello.success || !sameProof(hello.data.key, peer.key) || !proven(session, 'host', hello.data)) {
      log.warn(`Remoto: ${this.id.slice(0, 6)} não provou quem é; não mostrei nada`)
      throw new Unreachable('denied')
    }
    if (!hello.data.ok) throw new Unreachable('denied')
    if (this.stopped) return wire.close()
    if (hello.data.name !== peer.name || hello.data.platform !== peer.platform) this.d.store.update(this.id, { name: hello.data.name, platform: hello.data.platform })
    this.wire = wire
    this.since = Date.now()
    this.bye = null
    if (this.stale) clearTimeout(this.stale)
    this.stale = null
    wire.limit = HOST_LIMIT
    wire.afford = (size) => this.affords(size)
    wire.listen((m) => this.hear(wire, m))
    wire.onClose(() => this.dropped(wire))
    wire.send({ t: 'ready' })
    this.ping = setInterval(() => {
      if (Date.now() - wire.heardAt > SILENCE_MS) wire.close()
      else wire.send({ t: 'ping' })
    }, PING_MS)
    this.ping.unref?.()
    this.link = 'online'
    log.info(`Remoto: ${this.id.slice(0, 6)} online`)
    this.d.changed()
  }

  private hear(wire: Wire, raw: unknown): void {
    if (this.stopped) return
    const m = hostMessageSchema.safeParse(raw)
    if (!m.success) return wire.fault()
    if (m.data.t === 'bye') this.bye = m.data.gone ? 'denied' : 'closed'
    if (m.data.t !== 'patch') return
    this.shown = true
    if (!this.d.patch(this.id, prefixPatch(this.id, m.data.patch))) wire.fault()
  }

  private affords(size: number): boolean {
    const now = Date.now()
    this.work = Math.min(WORK.pool, this.work + ((now - this.workAt) / 1_000) * WORK.perSecond) - 1 - size / WORK.bytes
    this.workAt = now
    return this.work >= 0
  }

  private dropped(wire: Wire): void {
    if (this.wire !== wire) return
    this.wire = null
    if (this.ping) clearInterval(this.ping)
    this.ping = null
    if (this.stopped) return
    if (wire.broken) {
      log.warn(`Remoto: ${this.id.slice(0, 6)} mandou algo fora do contrato, ou demais; tento de novo daqui a pouco`)
      this.wait = RETRY_MS.max
    } else if (Date.now() - this.since > STEADY_MS) this.wait = RETRY_MS.first
    this.lost(this.bye ?? 'offline')
  }

  private lost(reason: Failure): void {
    // With nobody left to answer, its port closes: the no it said last is still the news.
    const link = reason === 'closed' && this.link === 'denied' ? 'denied' : reason
    this.setLink(link)
    // It said no: what it showed before is not ours to keep on screen.
    if (link === 'denied') this.forget()
    else if (this.shown && !this.stale) {
      this.stale = setTimeout(() => this.forget(), STALE_MS)
      this.stale.unref?.()
    }
    this.retry = setTimeout(() => {
      this.retry = null
      void this.attempt()
    }, this.wait)
    this.retry.unref?.()
    this.wait = Math.min(RETRY_MS.max, this.wait * 2)
  }

  private forget(): void {
    if (this.stale) clearTimeout(this.stale)
    this.stale = null
    if (!this.shown) return
    this.shown = false
    this.d.patch(this.id, null)
  }
}

// ---------- pairing ----------

/** Why a pairing did not happen, in the player's words. */
const PAIR_ERRORS: Record<Failure | 'code' | 'no', string> = {
  offline: 'Esse computador não respondeu. Ele está ligado e com o Tailscale conectado?',
  closed: 'O Agent Office do outro computador não está aceitando agora. Abra lá Configurações → Computadores → Aceitar um computador.',
  denied: 'O outro computador não aceitou a conexão. Gere um código novo e tente de novo.',
  outdated: 'As versões do Agent Office são diferentes demais. Atualize os dois computadores.',
  code: 'Código errado ou vencido. Confira na tela do outro computador.',
  no: 'O outro computador não aceitou o pareamento.',
}

/** Types the code at another computer and waits for its player to say yes. Resolves with the new pairing's id. */
export async function pairWith(d: Pick<ClientDeps, 'store' | 'platform' | 'awake'>, target: { address: string; port: number }, code: string, share: { floors: string[]; port: number }, signal?: AbortSignal): Promise<string> {
  let wire: Wire | null = null
  const abort = () => wire?.close()
  signal?.addEventListener('abort', abort)
  try {
    const me = d.store.me()
    wire = await dial(target.address, target.port)
    const session = await greetHost(wire, 'pair')
    const key = await codeKey(session, code)
    wire.send({ ...prove(session, 'guest', me), code: codeProof(session, 'guest', me.publicKey, key), name: d.store.name, platform: d.platform, port: share.port, share: share.floors.length > 0 })
    const first = pairReplySchema.safeParse(await wire.nextMessage(HANDSHAKE_MS * 2).catch(() => ({ t: 'no' })))
    if (!first.success) throw new Error(PAIR_ERRORS.denied)
    if (first.data.t === 'no') throw new Error(PAIR_ERRORS.code)
    const answer = first.data.t === 'yes' ? first : pairReplySchema.safeParse(await wire.nextMessage(4 * 60_000).catch(() => ({ t: 'no' })))
    if (!answer.success || answer.data.t !== 'yes') throw new Error(PAIR_ERRORS.no)
    const host = answer.data
    // Knowing the code proves it is the computer whose screen the player read.
    if (!proven(session, 'host', host) || !sameProof(codeProof(session, 'host', host.key, key), host.code) || sameProof(host.key, me.publicKey)) throw new Error(PAIR_ERRORS.denied)
    wire.send({ t: 'ready' })
    await wire.nextMessage(HANDSHAKE_MS)
    return d.store.add({
      key: Buffer.from(host.key, 'base64').toString('base64'),
      name: host.name,
      platform: host.platform,
      address: target.address,
      port: target.port,
      pairedAt: Date.now(),
      level: share.floors.length ? 'view' : 'off',
      floors: share.floors,
      watch: true,
    })
  } catch (err) {
    if (err instanceof Unreachable) throw new Error(PAIR_ERRORS[await whyNot(err.link, target.address, d.awake)], { cause: err })
    if (err instanceof WireFault) throw new Error(PAIR_ERRORS.no, { cause: err })
    throw err
  } finally {
    signal?.removeEventListener('abort', abort)
    wire?.close()
  }
}

