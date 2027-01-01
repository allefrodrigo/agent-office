import type { Socket } from 'node:net'
import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, scrypt, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto'

/**
 * The line between two paired offices: length-prefixed frames over TCP and the handshake
 * that opens it.
 *
 * Tailscale already encrypts the network. This layer answers another question: who is on the
 * other end. Each side makes a throwaway X25519 key, both derive the session keys from them,
 * and each side signs that exchange with its own Ed25519 key (the SIGMA pattern). A program
 * that sits in the middle, on either computer, cannot sign and cannot read or change a frame.
 * Everything after the first two frames is AES-256-GCM.
 *
 * Only the primitives of node:crypto, nothing home-made below this level.
 */

export const PROTOCOL = 1
/** Before the other side proved who it is, a frame is tiny. */
export const HELLO_LIMIT = 4 * 1024
/** What a guest that only looks may send: pings and where its player is. */
export const GUEST_LIMIT = 64 * 1024
/** What a guest that may talk sends: a message with its files (FAR_LIMITS.bytes, in base64). */
export const CALL_LIMIT = 12 * 1024 * 1024
/** What a host may send: the whole office with its logos. */
export const HOST_LIMIT = 16 * 1024 * 1024
export const HANDSHAKE_MS = 5_000

const TAG = 16
const CONTEXT = 'agent-office/peer/v1'

/** Why the line did not open. The text is for the log; the screen has its own words. */
export type WireError = 'closed' | 'timeout' | 'version' | 'identity' | 'code' | 'protocol'

export class WireFault extends Error {
  constructor(readonly kind: WireError) {
    super(`remote: ${kind}`)
  }
}

interface Cipher {
  key: Buffer
  count: bigint
}

const nonceOf = (c: Cipher): Buffer => {
  const iv = Buffer.alloc(12)
  iv.writeBigUInt64BE(c.count++, 4)
  return iv
}

/** Frames over a socket: [u32 length][payload]. Sealed once `secure` has run. */
export class Wire {
  /** Biggest frame taken from the other side; a bigger one drops the connection. */
  limit = HELLO_LIMIT
  /** Read from the socket and not joined yet. */
  private chunks: Buffer[] = []
  private held = 0
  /** Bytes it takes to make progress: joining before that would copy a big frame at every read. */
  private need = 0
  private queue: Buffer[] = []
  private waiter: { ok(b: Buffer): void; fail(e: WireFault): void } | null = null
  private reader: ((msg: unknown) => void) | null = null
  private out: Cipher | null = null
  private in: Cipher | null = null
  private dead = false
  private ending = false
  /** Set while something is expected before the first frame; returns what is left, or null to wait. */
  private before: ((b: Buffer) => Buffer | null) | null = null
  private closers = new Set<() => void>()
  /** When something last arrived (ms); half of a big message counts, or a slow network would cut it. */
  heardAt = Date.now()
  /** The other side broke the rules (a frame too big, one that does not open or parse, one nobody would take). */
  broken = false
  /** Asked before a frame is opened: false = this side is not going to work for it. */
  afford: ((size: number) => boolean) | null = null

  constructor(readonly socket: Socket) {
    socket.on('data', (d) => this.feed(d))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
    socket.setNoDelay(true)
  }

  get closed(): boolean {
    return this.dead
  }

  /** Said its last word; the line falls by itself. */
  get leaving(): boolean {
    return this.ending
  }

  /** Bytes sent that the other side has not taken yet. */
  get backlog(): number {
    return this.dead ? 0 : this.socket.writableLength
  }

  onClose(cb: () => void): void {
    if (this.dead) cb()
    else this.closers.add(cb)
  }

  /** Hangs up on a side that broke the rules. */
  fault(): void {
    if (this.dead) return
    this.broken = true
    this.close()
  }

  close(): void {
    if (this.dead) return
    this.dead = true
    this.socket.destroy()
    this.waiter?.fail(new WireFault('closed'))
    this.waiter = null
    this.queue = []
    this.chunks = []
    this.held = 0
    for (const cb of this.closers) cb()
    this.closers.clear()
  }

  /** Bytes already read from the socket before the wire took over. */
  feed(d: Buffer): void {
    if (this.dead) return
    this.keep(d)
    this.heardAt = Date.now()
    if (this.held < this.need) return
    let buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
    this.chunks = []
    this.held = 0
    if (this.before) {
      const rest = this.before(buf)
      if (this.dead) return
      if (!rest) return this.keep(buf)
      buf = rest
    }
    for (;;) {
      this.need = buf.length < 4 ? 4 : 4 + buf.readUInt32BE(0)
      if (this.need > 4 + this.limit) return this.fault()
      // What is left waits for the rest of its frame.
      if (buf.length < this.need || buf.length < 4) return this.keep(buf)
      const frame = buf.subarray(4, this.need)
      buf = buf.subarray(this.need)
      if (this.reader) this.deliver(frame)
      else if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        w.ok(frame)
      } else if (this.queue.length >= 8) return this.close()
      else this.queue.push(frame)
      if (this.dead) return
    }
  }

  private keep(d: Buffer): void {
    if (!d.length) return
    this.chunks.push(d)
    this.held += d.length
  }

  private deliver(frame: Buffer): void {
    if (this.afford && !this.afford(frame.length)) return this.fault()
    try {
      this.reader?.(JSON.parse(this.open(frame).toString('utf8')))
    } catch {
      this.fault()
    }
  }

  /**
   * Takes what comes before the first frame (Tailscale's PROXY header) off the line. `read`
   * answers undefined while bytes are missing and null when there is none.
   */
  prefix<T extends { size: number }>(read: (b: Buffer) => T | null | undefined, ms: number): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.before = null
        reject(new WireFault('timeout'))
      }, ms)
      this.onClose(() => (clearTimeout(timer), reject(new WireFault('closed'))))
      this.before = (b) => {
        const head = b.length ? read(b) : undefined
        if (head === undefined) return b.length > HELLO_LIMIT ? (this.close(), null) : null
        clearTimeout(timer)
        this.before = null
        resolve(head)
        return b.subarray(head?.size ?? 0)
      }
      this.need = 0
      this.feed(Buffer.alloc(0))
    })
  }

  /** The next frame as it came, for the handshake. */
  next(ms: number): Promise<Buffer> {
    const ready = this.queue.shift()
    if (ready) return Promise.resolve(ready)
    if (this.dead) return Promise.reject(new WireFault('closed'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null
        reject(new WireFault('timeout'))
      }, ms)
      this.waiter = {
        ok: (b) => (clearTimeout(timer), resolve(b)),
        fail: (e) => (clearTimeout(timer), reject(e)),
      }
    })
  }

  /** The next sealed message, for the handshake. */
  async nextMessage(ms: number): Promise<unknown> {
    const frame = await this.next(ms)
    try {
      return JSON.parse(this.open(frame).toString('utf8'))
    } catch {
      throw new WireFault('protocol')
    }
  }

  /** From now on every message goes to `cb`; one that does not open or parse drops the connection. */
  listen(cb: (msg: unknown) => void): void {
    this.reader = cb
    for (const frame of this.queue.splice(0)) this.deliver(frame)
  }

  raw(payload: Buffer): void {
    if (this.dead) return
    const head = Buffer.alloc(4)
    head.writeUInt32BE(payload.length)
    this.socket.write(Buffer.concat([head, payload]))
  }

  send(msg: unknown): void {
    if (this.dead || this.ending || !this.out) return
    const cipher = createCipheriv('aes-256-gcm', this.out.key, nonceOf(this.out))
    this.raw(Buffer.concat([cipher.update(JSON.stringify(msg), 'utf8'), cipher.final(), cipher.getAuthTag()]))
  }

  /** Sends, then hangs up once it is on its way. */
  sendLast(msg: unknown): void {
    this.send(msg)
    if (this.dead || this.ending) return
    this.ending = true
    // Hanging up at once could reset the line before the other side reads the last words.
    this.socket.end()
    setTimeout(() => this.close(), 1_000).unref()
  }

  secure(out: Buffer, inn: Buffer): void {
    this.out = { key: out, count: 0n }
    this.in = { key: inn, count: 0n }
  }

  private open(frame: Buffer): Buffer {
    if (!this.in || frame.length < TAG) throw new WireFault('protocol')
    const d = createDecipheriv('aes-256-gcm', this.in.key, nonceOf(this.in))
    d.setAuthTag(frame.subarray(frame.length - TAG))
    return Buffer.concat([d.update(frame.subarray(0, frame.length - TAG)), d.final()])
  }
}

// ---------- keys ----------

const ED25519 = Buffer.from('302a300506032b6570032100', 'hex')
const X25519 = Buffer.from('302a300506032b656e032100', 'hex')

const publicFrom = (prefix: Buffer, raw: Buffer): KeyObject => {
  if (raw.length !== 32) throw new WireFault('protocol')
  return createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' })
}

/** The 32 bytes of a public key. */
export const rawPublic = (key: KeyObject): Buffer => (key.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32)

export interface Identity {
  privateKey: KeyObject
  /** 32 bytes, base64. */
  publicKey: string
}

/** A computer's id: short, and it follows from its key, so nobody can take someone else's. */
export const peerIdOf = (publicKey: string): string => createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 16)

// ---------- handshake ----------

export type Mode = 'open' | 'pair'
export type Role = 'guest' | 'host'

interface Hello {
  v: number
  mode: Mode
  nonce: string
  eph: string
}

function readHello(frame: Buffer): Hello {
  let m: Partial<Hello>
  try {
    m = JSON.parse(frame.toString('utf8'))
  } catch {
    throw new WireFault('protocol')
  }
  const b64 = (s: unknown) => typeof s === 'string' && Buffer.from(s, 'base64').length === 32
  if (typeof m?.v !== 'number' || (m.mode !== 'open' && m.mode !== 'pair') || !b64(m.nonce) || !b64(m.eph)) throw new WireFault('protocol')
  return m as Hello
}

/** What both sides signed: the hash of the two hellos, exactly as they crossed the line. */
export interface Session {
  mode: Mode
  hash: Buffer
}

/** The two throwaway keys cross in the clear; from here on the line is sealed. */
export async function greet(wire: Wire, role: Role, mode?: Mode): Promise<Session> {
  const eph = generateKeyPairSync('x25519')
  const mine = (m: Mode) => Buffer.from(JSON.stringify({ v: PROTOCOL, mode: m, nonce: randomBytes(32).toString('base64'), eph: rawPublic(eph.publicKey).toString('base64') } satisfies Hello))
  let guestHello: Buffer
  let hostHello: Buffer
  let theirs: Hello
  if (role === 'guest') {
    guestHello = mine(mode ?? 'open')
    wire.raw(guestHello)
    hostHello = await wire.next(HANDSHAKE_MS)
    theirs = readHello(hostHello)
  } else {
    guestHello = await wire.next(HANDSHAKE_MS)
    theirs = readHello(guestHello)
    hostHello = mine(theirs.mode)
    wire.raw(hostHello)
  }
  if (theirs.v !== PROTOCOL) throw new WireFault('version')
  if (role === 'guest' && theirs.mode !== (mode ?? 'open')) throw new WireFault('protocol')
  const hash = createHash('sha256').update(CONTEXT).update(sized(guestHello)).update(sized(hostHello)).digest()
  let shared: Buffer
  try {
    shared = diffieHellman({ privateKey: eph.privateKey, publicKey: publicFrom(X25519, Buffer.from(theirs.eph, 'base64')) })
  } catch {
    throw new WireFault('protocol')
  }
  const keys = Buffer.from(hkdfSync('sha256', shared, hash, `${CONTEXT} keys`, 64))
  const [fromGuest, fromHost] = [keys.subarray(0, 32), keys.subarray(32)]
  if (role === 'guest') wire.secure(fromGuest, fromHost)
  else wire.secure(fromHost, fromGuest)
  return { mode: theirs.mode, hash }
}

const sized = (b: Buffer): Buffer => {
  const n = Buffer.alloc(4)
  n.writeUInt32BE(b.length)
  return Buffer.concat([n, b])
}

const statement = (s: Session, role: Role, publicKey: string): Buffer => Buffer.concat([Buffer.from(`${CONTEXT} ${s.mode} ${role}\0`), s.hash, Buffer.from(publicKey, 'base64')])

/** "This is me, on this line": the signature only works for this pair of throwaway keys. */
export function prove(s: Session, role: Role, me: Identity): { key: string; sig: string } {
  return { key: me.publicKey, sig: sign(null, statement(s, role, me.publicKey), me.privateKey).toString('base64') }
}

export function proven(s: Session, role: Role, claim: { key: string; sig: string }): boolean {
  try {
    return verify(null, statement(s, role, claim.key), publicFrom(ED25519, Buffer.from(claim.key, 'base64')), Buffer.from(claim.sig, 'base64'))
  } catch {
    return false
  }
}

/**
 * The pairing code, proved without being sent. scrypt makes each guess slow for whoever
 * records the exchange; by then the code (5 minutes, one use) is worth nothing.
 */
export function codeKey(s: Session, code: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(code, s.hash, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))))
}

export const codeProof = (s: Session, role: Role, publicKey: string, key: Buffer): string => createHmac('sha256', key).update(statement(s, role, publicKey)).digest('base64')

export function sameProof(a: string, b: string): boolean {
  const x = Buffer.from(a, 'base64')
  const y = Buffer.from(b, 'base64')
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}
