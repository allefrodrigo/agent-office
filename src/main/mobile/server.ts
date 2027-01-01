import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, rmSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { encode, frame, Joiner, LINE, MOBILE_LIMITS, MOBILE_ONE_WAY, mobileRule, Outbox, pieces, unframe, type FromPhone, type ToPhone } from '@shared/mobile'
import type { OfficeEvent, OfficeState, RemoteState } from '@shared/types'
import { mediaFile, MEDIA_SCHEME } from '../creative/protocol'
import { log } from '../log'
import { askingPhone } from '../native'
import { folderView } from './folders'
import { Guest, type GuestDeps } from './guest'
import { MANIFEST, officeCsp, PAIR_CSP, PAIR_PAGE, SERVICE_WORKER } from './page'
import { pushSubSchema, type Vapid } from './push'
import type { MobileStore, PhoneRecord } from './store'

/**
 * The door for the player's phones: HTTP and WebSocket on 127.0.0.1. `tailscale serve` puts HTTPS
 * in front of it (ADR 0027); nothing listens on the network.
 *
 * WARNING: whoever gets past this door runs commands on this computer. So: the code is random,
 * works once and burns after five wrong tries; the key a phone keeps is 32 random bytes in an
 * HttpOnly cookie; every change asks for our own Origin, which another site cannot forge; and
 * before the key, only the code page and the icons go out.
 */

/** Answers a file of the page: the built renderer, or the dev server. */
export type PageFiles = (path: string, query?: string) => Promise<{ type: string; body: Buffer; encoding?: string; forever?: boolean } | null>

/** What the app does for each `office:*` channel (tap.ts). `page` is the one calling. */
export interface Channels {
  call(method: string, args: unknown[], page: string): unknown
  send(method: string, args: unknown[], page: string): void
}

export interface ServerDeps {
  store: MobileStore
  files: PageFiles
  channels: Channels
  /** Who is calling, by the Tailscale address. Only ever a reason to refuse: null = somebody else's device. undefined = Tailscale did not say. */
  who?(ip: string): Promise<{ name: string } | null | undefined>
  floors: GuestDeps['floors']
  /** A phone came, left, was paired or asked for notifications. */
  changed(): void
  /** A new phone came in with the code. */
  paired?(name: string): void
  /** A page is gone for good: what it kept open on the computer closes. */
  left?(page: string): void
  vapid(): Vapid
  dev?: boolean
  now?: () => number
}

/** One page of a phone. It outlives the line: the signal drops, the page comes back and goes on. */
interface Seat {
  /** Said in `ready`. A page that never got that `ready` cannot go on from here: its numbers are of another line. */
  id: string
  tab: string
  phone: string
  guest: Guest
  /** null = the line dropped at `leftAt`. */
  ws: WebSocket | null
  leftAt: number
  /** What goes to the page, kept until it says it read it. */
  out: Outbox
  /** The last message of the page already done: it does not run twice. */
  heard: number
  /** The office is on the phone's screen. */
  seen: boolean
  alive: boolean
  calls: number
  rate: { at: number; n: number }
}

const COOKIE = '__Host-agent-office'
/** Files anyone may read: they carry nothing of the office. */
const PUBLIC = /^\/mobile\/icon-(mask-)?\d{2,3}\.png$/
const PING_MS = 20_000
/** While a long message arrives, the phone hears this often that the line is alive. */
const TELL_MS = 1_000
/** How long Tailscale's answer about a device is worth. */
const KNOWN_MS = 30_000
const REFUSED_MS = 3_000
/** Nobody takes this long to send twelve letters, nor stays this quiet in the middle of a file. */
const PAIR_MS = 10_000
const STUCK_MS = 60_000

const helloSchema = z.object({ tab: z.string().regex(/^[\w-]{16,64}$/), seat: z.string().max(64), got: z.number().int().min(0) })
const pairSchema = z.object({ code: z.string().max(40) })

const NO_STORE = { 'Cache-Control': 'no-store' }
const SAFE = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()',
}

/** One file of the disk, or the part of it a <video> asks for. */
async function sendFile(req: IncomingMessage, res: ServerResponse, path: string, headers: Record<string, string>): Promise<void> {
  const { size } = await stat(path)
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
  let from = 0
  let to = size - 1
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      from = Number(range[1])
      if (range[2]) to = Math.min(to, Number(range[2]))
    } else from = Math.max(0, size - Number(range[2]))
    if (from > to) {
      res.writeHead(416, { ...SAFE, 'Content-Range': `bytes */${size}` }).end()
      return
    }
  }
  res.writeHead(range ? 206 : 200, {
    ...SAFE,
    ...headers,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(Math.max(0, to - from + 1)),
    ...(range ? { 'Content-Range': `bytes ${from}-${to}/${size}` } : {}),
  })
  if (req.method === 'HEAD' || !size) return void res.end()
  await pipeline(createReadStream(path, { start: from, end: to }), res)
}

const MEDIA_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' }

export class MobileServer {
  private http: Server | null = null
  private sockets = new Set<Duplex>()
  private wss = new WebSocketServer({ noServer: true, maxPayload: MOBILE_LIMITS.piece * 4, perMessageDeflate: { threshold: 1_024, zlibDeflateOptions: { level: 4 } } })
  private seats = new Set<Seat>()
  private code: { value: string; expiresAt: number; tries: number } | null = null
  private beat: NodeJS.Timeout | null = null
  /** Whose device each address is, as Tailscale said a moment ago. */
  private devices = new Map<string, { until: number; who: Promise<{ name: string } | null | undefined> }>()
  /** `https://mac.tailnet.ts.net:47611`: the only address this door answers by. */
  private origin = ''
  private now: () => number

  constructor(private d: ServerDeps) {
    this.now = d.now ?? Date.now
  }

  /** Listens on 127.0.0.1; returns the port. */
  async start(port = 0): Promise<number> {
    if (this.http) return (this.http.address() as AddressInfo).port
    const server = createServer((req, res) => {
      this.route(req, res).catch((err: unknown) => {
        log.warn('Celular: pedido falhou:', err instanceof Error ? err.message : String(err))
        if (!res.headersSent) res.writeHead(500, { ...SAFE, ...NO_STORE })
        res.end()
      })
    })
    server.headersTimeout = 10_000
    // A video from the phone takes longer than Node's five minutes; `upload` and `body` watch their own.
    server.requestTimeout = 0
    server.maxConnections = 200
    server.on('connection', (s) => {
      this.sockets.add(s)
      s.on('close', () => this.sockets.delete(s))
    })
    server.on('upgrade', (req, socket, head) => void this.upgrade(req, socket, head).catch(() => socket.destroy()))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve())
    })
    this.http = server
    this.beat = setInterval(() => this.heartbeat(), PING_MS)
    this.beat.unref?.()
    return (server.address() as AddressInfo).port
  }

  /** Everybody out and nobody in, with the port still held: with no origin, every request is refused. */
  shut(): void {
    this.cancelOffer()
    this.origin = ''
    for (const s of this.seats) this.leave(s, LINE.off)
    // The goodbye above goes out first.
    const open = [...this.sockets]
    setTimeout(() => open.forEach((s) => s.destroy()), 300).unref?.()
  }

  stop(): void {
    this.shut()
    if (this.beat) clearInterval(this.beat)
    this.beat = null
    this.http?.close()
    this.http = null
  }

  /** Where the phones see this door. */
  setOrigin(origin: string): void {
    this.origin = origin
  }

  // ---------- who comes in ----------

  offer(code: string): number {
    const expiresAt = this.now() + MOBILE_LIMITS.offerMs
    this.code = { value: code, expiresAt, tries: 0 }
    return expiresAt
  }

  cancelOffer(): void {
    this.code = null
  }

  online(id: string): boolean {
    return [...this.seats].some((s) => s.phone === id && s.ws)
  }

  /** The office is on this phone's screen right now. */
  watching(id: string): boolean {
    return [...this.seats].some((s) => s.phone === id && s.ws && s.seen)
  }

  /** The phone leaves now. */
  drop(id: string): void {
    for (const s of this.seats) if (s.phone === id) this.leave(s, LINE.forgotten)
  }

  /** The page is gone for good: what it waited for and what waited for it goes too. */
  private leave(s: Seat, why: number): void {
    this.seats.delete(s)
    s.guest.close()
    this.d.left?.(s.id)
    s.ws?.close(why)
    s.ws = null
  }

  private phoneOf(req: IncomingMessage): PhoneRecord | undefined {
    const cookie = String(req.headers.cookie ?? '')
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${COOKIE}=`))
    return this.d.store.byKey(cookie?.slice(COOKIE.length + 1))
  }

  /** The address asked for is ours: a name of somebody else's pointed at 127.0.0.1 (DNS rebinding) stops here. */
  private rightHost(req: IncomingMessage): boolean {
    return !!this.origin && req.headers.host?.toLowerCase() === new URL(this.origin).host
  }

  /** The request was made by our own page. */
  private ours(req: IncomingMessage): boolean {
    return req.headers.origin === this.origin
  }

  /** `tailscale serve` writes this header itself and drops the one that came from outside. */
  private address(req: IncomingMessage): string {
    return String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim()
  }

  /**
   * WARNING: this door is never for the open internet. If somebody turns Tailscale Funnel on for this
   * port, what comes that way has a public address, and stops here before any page. So does what
   * did not come through Tailscale at all.
   */
  private fromOutside(req: IncomingMessage): boolean {
    const ip = this.address(req)
    return req.headers['tailscale-funnel-request'] !== undefined || (ip ? !tailnetAddress(ip) : !!this.d.who)
  }

  /** Tailscale says the device is not the player's. Missing = not told, and the code or the key decide alone. */
  private async stranger(req: IncomingMessage): Promise<{ name?: string; refused: boolean }> {
    const ip = this.address(req)
    if (!ip || !this.d.who) return { refused: false }
    let asked = this.devices.get(ip)
    // A page asks for dozens of files, and each question to Tailscale is a process.
    if (!asked || asked.until < this.now()) {
      if (this.devices.size >= 200) this.devices.clear()
      const fresh = { until: this.now() + KNOWN_MS, who: this.d.who(ip).catch(() => undefined) }
      this.devices.set(ip, (asked = fresh))
      // A no is worth less: the player may be changing accounts right now.
      void fresh.who.then((who) => who || (fresh.until = this.now() + REFUSED_MS))
    }
    const who = await asked.who
    return { name: who?.name, refused: who === null }
  }

  /** The phone of this key, on a device of the player's. null = on somebody else's: a key that leaked opens nothing. */
  private async caller(req: IncomingMessage): Promise<PhoneRecord | null | undefined> {
    if (!this.phoneOf(req)) return undefined
    if ((await this.stranger(req)).refused) return null
    // Asked again: the phone may have been forgotten, or the office closed to phones, meanwhile.
    return this.origin ? this.phoneOf(req) : undefined
  }

  // ---------- HTTP ----------

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const end = (status: number, body = '', headers: Record<string, string> = {}) => void res.writeHead(status, { ...SAFE, ...NO_STORE, 'Content-Type': 'text/plain; charset=utf-8', ...headers }).end(body)
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => end(status, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    if (this.fromOutside(req)) return end(403, '', { Connection: 'close' })
    if (!this.rightHost(req)) return end(421)
    const url = new URL(req.url ?? '/', this.origin)
    const path = url.pathname
    if (req.method === 'POST') {
      // `close`: whoever is refused does not keep the connection by sending a body forever.
      if (!this.ours(req)) return end(403, '', { Connection: 'close' })
      if (path === '/pair') return this.pair(req, json)
      const phone = await this.caller(req)
      if (!phone) return end(phone === null ? 403 : 401, '', { Connection: 'close' })
      if (path === '/upload') return this.upload(req, url, phone, json)
      if (path === '/leave') {
        this.d.store.remove(phone.id)
        this.drop(phone.id)
        this.d.changed()
        return json(200, {}, { 'Set-Cookie': this.cookie('', 0) })
      }
      return end(404, '', { Connection: 'close' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, '', { Allow: 'GET, HEAD, POST', Connection: 'close' })
    if (path === '/manifest.webmanifest') return end(200, MANIFEST, { 'Content-Type': 'application/manifest+json' })
    if (path === '/sw.js') return end(200, SERVICE_WORKER, { 'Content-Type': 'text/javascript; charset=utf-8' })
    const open = PUBLIC.test(path)
    const phone = open ? undefined : await this.caller(req)
    if (phone === null) return end(403, '', { Connection: 'close' })
    if (!phone && !open) return path === '/' ? end(200, PAIR_PAGE, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAIR_CSP }) : end(401)
    if (phone) {
      if (path.startsWith('/media/')) return this.media(req, res, url, end)
      if (path.startsWith('/get/')) return this.download(req, res, path.slice(5), phone, end)
    }
    const file = await (path === '/' ? this.d.files('/mobile.html') : this.d.files(path, url.search))
    if (!file) return end(404)
    res.writeHead(200, {
      ...SAFE,
      'Content-Type': file.type,
      'Content-Length': String(file.body.length),
      'Cache-Control': file.forever ? 'private, max-age=31536000, immutable' : 'no-cache',
      ...(file.encoding ? { 'Content-Encoding': file.encoding } : {}),
      // By any of its addresses, `/mobile.html` too.
      ...(file.type.startsWith('text/html') ? { 'Content-Security-Policy': officeCsp(this.origin, this.d.dev), ...NO_STORE } : {}),
      ...(path === '/' ? { 'Set-Cookie': this.renew(req) } : {}),
    })
    res.end(req.method === 'HEAD' ? undefined : file.body)
  }

  // WARNING: cookies ignore the port, so another HTTPS server under this same name would receive this
  // one. Only who controls Tailscale on this computer can put one there; no other machine ever sees it.
  private cookie(key: string, seconds: number): string {
    return `${COOKIE}=${key}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Strict`
  }

  /** The same key for another 30 days: whoever keeps coming does not need a code. */
  private renew(req: IncomingMessage): string {
    const key = String(req.headers.cookie ?? '').split(`${COOKIE}=`)[1]?.split(';')[0] ?? ''
    return this.cookie(key, MOBILE_LIMITS.idleDays * 86_400)
  }

  private async body(req: IncomingMessage, max: number): Promise<string | null> {
    const parts: Buffer[] = []
    let size = 0
    const late = setTimeout(() => req.destroy(), PAIR_MS)
    try {
      for await (const part of req as AsyncIterable<Buffer>) {
        size += part.length
        if (size > max) return null
        parts.push(part)
      }
    } finally {
      clearTimeout(late)
    }
    return Buffer.concat(parts).toString('utf8')
  }

  private async pair(req: IncomingMessage, json: (status: number, body: unknown, headers?: Record<string, string>) => void): Promise<void> {
    const text = await this.body(req, 1_000)
    let asked: string
    try {
      asked = pairSchema.parse(JSON.parse(text ?? '')).code
    } catch {
      return json(400, { error: 'O código tem 12 letras e números.' })
    }
    // With no code on the screen there is nothing to try, nor a reason to ask Tailscale.
    if (!this.code) return json(410, { error: 'Este código venceu ou já foi usado. Gere outro no computador.' })
    const from = await this.stranger(req)
    if (from.refused) return json(403, { error: 'Este aparelho está no Tailscale com outra conta. Entre com a mesma conta do computador.' })
    // No await from here to the end: two tries at once cannot share one chance.
    const code = this.code
    if (!code || code.expiresAt < this.now()) {
      this.code = null
      return json(410, { error: 'Este código venceu ou já foi usado. Gere outro no computador.' })
    }
    // The code is checked as a whole; five tries out of 31^12 leave nothing to measure.
    if (asked !== code.value) {
      if (++code.tries >= MOBILE_LIMITS.tries) {
        this.code = null
        log.warn('Celular: código queimado depois de tentativas erradas')
        this.d.changed()
        return json(410, { error: 'Muitas tentativas erradas. Gere outro código no computador.' })
      }
      return json(403, { error: 'Código errado. Confira na tela do computador.' })
    }
    this.code = null
    if (this.d.store.phones().length >= MOBILE_LIMITS.phones) return json(409, { error: `Já são ${MOBILE_LIMITS.phones} celulares. Esqueça um no computador e tente de novo.` })
    const name = from.name || systemOf(String(req.headers['user-agent'] ?? ''))
    const { key } = this.d.store.add(name)
    log.info('Celular: um celular entrou com o código')
    json(200, {}, { 'Set-Cookie': this.cookie(key, MOBILE_LIMITS.idleDays * 86_400) })
    this.d.paired?.(name)
    this.d.changed()
  }

  /** A local image or video of the studio, as office-media:// in the window. */
  private async media(req: IncomingMessage, res: ServerResponse, url: URL, end: (status: number) => void): Promise<void> {
    const path = mediaFile(`${MEDIA_SCHEME}://f/${url.pathname.slice('/media/'.length)}`)
    if (!path) return end(404)
    await sendFile(req, res, path, { 'Content-Type': MEDIA_TYPES[path.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'private, no-cache' })
  }

  private async download(req: IncomingMessage, res: ServerResponse, token: string, phone: PhoneRecord, end: (status: number) => void): Promise<void> {
    const file = [...this.seats].filter((s) => s.phone === phone.id).map((s) => s.guest.take(token)).find(Boolean)
    if (!file) return end(404)
    try {
      await sendFile(req, res, file.path, { ...NO_STORE, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` })
    } finally {
      rmSync(file.path, { force: true })
    }
  }

  /** A file chosen on the phone for a picker that is open. */
  private async upload(req: IncomingMessage, url: URL, phone: PhoneRecord, json: (status: number, body: unknown) => void): Promise<void> {
    const ask = url.searchParams.get('ask') ?? ''
    const guest = [...this.seats].find((s) => s.phone === phone.id && s.guest.wantsFiles(ask))?.guest
    const to = guest?.receive(ask, url.searchParams.get('name') ?? '')
    if (!guest || !to) return json(409, { error: 'O computador não espera mais esse arquivo. Escolha de novo.' })
    if (Number(req.headers['content-length'] ?? 0) > MOBILE_LIMITS.upload) return json(413, { error: 'Esse arquivo passa de 512 MB.' })
    let size = 0
    req.setTimeout(STUCK_MS, () => req.destroy())
    try {
      await pipeline(
        req,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const part of source) {
            size += part.length
            if (size > MOBILE_LIMITS.upload) throw new Error('grande demais')
            yield part
          }
        },
        createWriteStream(to, { flags: 'wx', mode: 0o600 }),
      )
    } catch {
      rmSync(to, { force: true })
      return json(400, { error: 'O arquivo não chegou inteiro. Tente de novo.' })
    }
    guest.received(ask, to)
    json(200, {})
  }

  // ---------- the line ----------

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refuse = (status: string) => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.on('error', () => socket.destroy())
    if (this.fromOutside(req) || !this.rightHost(req) || !this.ours(req) || req.url !== '/line') return refuse('403 Forbidden')
    const phone = await this.caller(req)
    if (!phone) return refuse(phone === null ? '403 Forbidden' : '401 Unauthorized')
    this.wss.handleUpgrade(req, socket, head, (ws) => this.open(ws, phone))
  }

  private open(ws: WebSocket, phone: PhoneRecord): void {
    let seat: Seat | null = null
    const parts = new Joiner()
    let told = 0
    ws.on('error', () => ws.terminate())
    ws.on('pong', () => seat && (seat.alive = true))
    ws.on('close', () => {
      // The page may be back already, on another line.
      if (!seat || seat.ws !== ws) return
      seat.ws = null
      seat.leftAt = this.now()
      this.d.store.seen(phone.id)
      this.d.changed()
    })
    ws.on('message', (data, binary) => {
      let n: number
      let m: FromPhone
      try {
        if (binary) throw new Error('binário')
        const whole = parts.take(String(data))
        if (whole === null) {
          // Before the hello there is nothing long to say.
          if (!seat) throw new Error('sem apresentação')
          if (seat.ws !== ws) return
          seat.alive = true
          const at = this.now()
          if (at - told < TELL_MS) return
          told = at
          return ws.send(frame(0, encode({ t: 'got', n: seat.heard })))
        }
        ;({ n, m } = unframe<FromPhone>(whole))
      } catch {
        return ws.close(LINE.rude)
      }
      if (!seat) {
        const hello = m.t === 'hello' ? helloSchema.safeParse(m) : null
        // Forgotten between the handshake and the hello.
        if (!hello?.success || !this.http || !this.d.store.phones().some((p) => p.id === phone.id)) return ws.close(LINE.rude)
        seat = this.sit(ws, phone, hello.data)
        this.d.store.seen(phone.id)
        return this.d.changed()
      }
      if (seat.ws !== ws) return
      seat.alive = true
      const now = this.now()
      if (now - seat.rate.at > 10_000) seat.rate = { at: now, n: 0 }
      if (++seat.rate.n > MOBILE_LIMITS.rate) return ws.close(LINE.rude)
      if (m.t === 'got') return seat.out.read(Number(m.n))
      if (n > 0) {
        // Sent again after a drop: done the first time.
        const again = n <= seat.heard
        // One is missing in the middle: this line cannot be trusted to go on.
        if (!again && n !== seat.heard + 1) return ws.close(LINE.rude)
        if (!again) seat.heard = n
        ws.send(frame(0, encode({ t: 'got', n: seat.heard })))
        if (!again) this.hear(seat, m)
      } else if (m.t === 'hi') ws.send(frame(0, encode({ t: 'got', n: seat.heard })))
      else if (m.t === 'seen') seat.seen = m.on === true
    })
  }

  /** The page's own seat, where it stopped; or a new one. */
  private sit(ws: WebSocket, phone: PhoneRecord, hello: { tab: string; seat: string; got: number }): Seat {
    const mate = [...this.seats].find((s) => s.phone === phone.id && s.tab === hello.tab)
    mate?.ws?.terminate()
    const old = mate?.id === hello.seat ? mate : undefined
    if (mate && !old) this.leave(mate, LINE.slow)
    const seat: Seat = old ?? { id: randomUUID(), tab: hello.tab, phone: phone.id, guest: new Guest({ say: (m) => this.say(seat, m), floors: this.d.floors }), ws, leftAt: 0, out: new Outbox(), heard: 0, seen: true, alive: true, calls: 0, rate: { at: 0, n: 0 } }
    Object.assign(seat, { ws, seen: true, alive: true })
    if (!old) {
      this.seats.add(seat)
      const mine = [...this.seats].filter((s) => s.phone === phone.id)
      // Away first, then the oldest.
      for (const s of mine.sort((a, b) => Number(!!a.ws) - Number(!!b.ws)).slice(0, Math.max(0, mine.length - MOBILE_LIMITS.tabs))) if (s !== seat) this.leave(s, LINE.crowded)
    }
    if (old) seat.out.read(hello.got)
    ws.send(frame(0, encode({ t: 'ready', back: !!old, seat: seat.id, heard: seat.heard, phone: phone.name, push: !!this.d.store.phones().find((p) => p.id === phone.id)?.push, vapid: this.d.vapid().publicKey })))
    for (const f of seat.out.again()) for (const p of pieces(f)) ws.send(p)
    return seat
  }

  private say(seat: Seat, m: ToPhone): void {
    this.sayText(seat, encode(m))
  }

  private sayText(seat: Seat, text: string): void {
    if (!this.seats.has(seat)) return
    const f = seat.out.add(text)
    const { messages, bytes } = MOBILE_LIMITS.waiting
    // It stopped reading: it starts over when it comes back, and this computer's memory stays free.
    if (seat.out.size > messages || seat.out.bytes > bytes) return this.leave(seat, LINE.slow)
    if (seat.ws?.readyState === seat.ws?.OPEN) for (const p of pieces(f)) seat.ws?.send(p)
  }

  private hear(seat: Seat, m: FromPhone): void {
    switch (m.t) {
      case 'call':
        return void this.call(seat, m)
      case 'send':
        if (Array.isArray(m.a) && typeof m.m === 'string' && MOBILE_ONE_WAY.has(m.m) && mobileRule(m.m) === 'yes') this.d.channels.send(m.m, m.a, seat.id)
        return
      case 'answer':
        return seat.guest.answer(String(m.id), m.v)
      case 'walk': {
        const id = String(m.id)
        if (!seat.guest.walking(id)) return
        return void folderView(String(m.path)).then(
          (at) => this.say(seat, { t: 'folder', id, at }),
          (err: unknown) => this.say(seat, { t: 'folder', id, at: { path: '', folders: [] }, error: err instanceof Error ? err.message : String(err) }),
        )
      }
      case 'push': {
        const sub = m.sub === null ? null : pushSubSchema.safeParse(m.sub)
        if (sub && !sub.success) return
        this.d.store.setPush(seat.phone, sub?.data)
        return this.d.changed()
      }
    }
  }

  private async call(seat: Seat, m: { id: number; m: string; a: unknown[] }): Promise<void> {
    const id = Number(m.id)
    const method = String(m.m)
    const fail = (message: string) => this.say(seat, { t: 'err', id, message })
    const rule = mobileRule(method)
    if (rule !== 'yes' && rule !== 'there') return fail(rule === 'no' ? 'Isso só dá para fazer no computador.' : 'O computador não conhece esse pedido. Recarregue a página.')
    if (!Array.isArray(m.a) || m.a.length > 8) return fail('Pedido inválido.')
    if (seat.calls >= MOBILE_LIMITS.calls) return fail('Pedidos demais ao mesmo tempo. Espere um momento.')
    seat.calls++
    const errand = seat.guest.errand()
    try {
      const v = await askingPhone(errand, () => this.d.channels.call(method, m.a, seat.id))
      this.say(seat, { t: 'ok', id, v: errand.done(forPhone(method, v)) })
    } catch (err) {
      errand.done(undefined, true)
      fail(err instanceof Error ? err.message : String(err))
    } finally {
      seat.calls--
    }
  }

  private heartbeat(): void {
    const known = new Set(this.d.store.phones().map((p) => p.id))
    for (const s of this.seats) {
      // Forgotten for being away for too many days, or a page that did not come back.
      if (!known.has(s.phone)) this.leave(s, LINE.forgotten)
      else if (!s.ws) {
        if (this.now() - s.leftAt > MOBILE_LIMITS.waiting.ms) this.leave(s, LINE.slow)
      } else if (!s.alive) s.ws.terminate()
      else {
        s.alive = false
        s.ws.ping()
      }
    }
  }

  /** Every event of the office, to the pages that are open or about to come back. */
  event(e: OfficeEvent): void {
    if (!this.seats.size) return
    const text = encode({ t: 'ev', e: e.type === 'remote' ? { ...e, remote: withoutCode(e.remote) } : e })
    for (const s of this.seats) this.sayText(s, text)
  }
}

/**
 * WARNING: the code on this computer's screen lets another computer in. Only who is in front of it
 * may read it: with a stolen phone, somebody would pair a computer of their own.
 */
const withoutCode = (r: RemoteState): RemoteState => (r.offer ? { ...r, offer: null } : r)

function forPhone(method: string, v: unknown): unknown {
  if (method === 'remoteState') return withoutCode(v as RemoteState)
  const s = method === 'getState' ? (v as OfficeState | undefined) : undefined
  return s?.remote ? { ...s, remote: withoutCode(s.remote) } : v
}

/** The ranges Tailscale gives its devices: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function tailnetAddress(ip: string): boolean {
  const v4 = /^(?:::ffff:)?100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/i.exec(ip)
  return v4 ? Number(v4[1]) >= 64 && Number(v4[1]) <= 127 : /^fd7a:115c:a1e0:/i.test(ip)
}

/** What to call a phone Tailscale did not name. */
export function systemOf(agent: string): string {
  if (/iPhone/.test(agent)) return 'iPhone'
  if (/iPad/.test(agent)) return 'iPad'
  if (/Android/.test(agent)) return 'Android'
  return 'Celular'
}
