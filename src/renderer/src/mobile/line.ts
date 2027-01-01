import { encode, frame, Joiner, LINE, Outbox, pieces, unframe, type FromPhone, type ToPhone } from '@shared/mobile'

/**
 * The phone's end of the line to the computer (src/main/mobile/server.ts is the other). Mobile
 * networks drop all the time: the line opens again by itself and goes on where it stopped.
 */

/** `lost`: away for too long, or the app started again: what the page shows is old. */
export type LineState = 'online' | 'offline' | 'lost'
export type Ready = Extract<ToPhone, { t: 'ready' }>

const RETRY_MS = [300, 1_000, 2_000, 4_000, 8_000]
/** Without an answer for this long, the line is dead even if the browser does not know it yet. */
const ANSWER_MS = 6_000
const CHECK_MS = 20_000
/** What the computer may forget is told this often. */
const GOT_MS = 1_000

export class Line {
  private ws: WebSocket | null = null
  private readonly tab = crypto.randomUUID()
  private out = new Outbox()
  private parts = new Joiner()
  /** The line the numbers below belong to. */
  private seat = ''
  /** The last message of the computer already read. */
  private got = 0
  private telling = 0
  private calls = new Map<number, { resolve(v: unknown): void; reject(err: Error): void }>()
  private nextCall = 1
  private tries = 0
  private retry = 0
  private doubt = 0
  private met = false
  private closed = false
  ready: Ready | null = null

  constructor(
    private url: string,
    private on: {
      message(m: ToPhone): void
      state(s: LineState): void
      ready(r: Ready): void
      /** The computer forgot this phone, or never knew it: only a new code brings it back. */
      refused(): void
    },
  ) {}

  open(): void {
    document.addEventListener('visibilitychange', () => {
      this.now({ t: 'seen', on: document.visibilityState === 'visible' })
      if (document.visibilityState === 'visible') this.check()
    })
    window.addEventListener('online', () => this.check())
    window.addEventListener('pageshow', () => this.check())
    setInterval(() => document.visibilityState === 'visible' && this.check(), CHECK_MS)
    this.connect()
  }

  get online(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && !!this.ready
  }

  call(method: string, args: unknown[]): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('O celular não está mais conectado ao computador.'))
    const id = this.nextCall++
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject })
      this.say({ t: 'call', id, m: method, a: args })
    })
  }

  /** Counted: it gets there once, now or when the line is back. */
  say(m: FromPhone): void {
    const f = this.out.add(encode(m))
    if (this.online) this.send(f)
  }

  private send(f: string): void {
    for (const p of pieces(f)) this.ws!.send(p)
  }

  /** Only makes sense now. */
  now(m: FromPhone): void {
    if (this.online) this.ws!.send(frame(0, encode(m)))
  }

  /** Back on the screen, or the network changed: is the line still there? */
  private check(): void {
    if (this.closed) return
    if (!this.ws) return this.connect()
    if (!this.online || this.doubt) return
    this.now({ t: 'hi' })
    this.doubt = window.setTimeout(() => this.drop(), ANSWER_MS)
  }

  private connect(): void {
    clearTimeout(this.retry)
    if (this.closed || this.ws) return
    const ws = new WebSocket(this.url)
    this.ws = ws
    this.parts = new Joiner()
    let opened = false
    const slow = window.setTimeout(() => !this.ready || this.ws !== ws || ws.readyState !== WebSocket.OPEN ? this.drop() : undefined, 15_000)
    ws.onopen = () => {
      opened = true
      ws.send(frame(0, encode({ t: 'hello', tab: this.tab, seat: this.seat, got: this.got })))
    }
    ws.onmessage = (e) => this.ws === ws && this.read(String(e.data))
    ws.onclose = (e) => {
      clearTimeout(slow)
      if (this.ws !== ws) return
      if (e.code === LINE.forgotten) return this.refuse()
      this.drop()
      // Back right away, it would push out the page that took its place: it waits to be looked at again.
      if (e.code === LINE.crowded) return clearTimeout(this.retry)
      // A browser does not say why a WebSocket was refused: ask over HTTP.
      if (!opened) void this.known().then((yes) => yes || this.refuse())
    }
  }

  private async known(): Promise<boolean> {
    try {
      return (await fetch('/mobile.html', { method: 'HEAD', cache: 'no-store' })).status !== 401
    } catch {
      return true
    }
  }

  private refuse(): void {
    if (this.closed) return
    this.closed = true
    this.ws?.close()
    this.ws = null
    this.fail('O computador esqueceu este celular.')
    this.on.refused()
  }

  /** This WebSocket is over; another one follows. */
  private drop(): void {
    const ws = this.ws
    this.ws = null
    const was = !!this.ready
    this.ready = null
    clearTimeout(this.doubt)
    this.doubt = 0
    ws?.close()
    if (this.closed) return
    if (was || !this.met) this.on.state('offline')
    clearTimeout(this.retry)
    this.retry = window.setTimeout(() => this.connect(), RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)])
  }

  private read(text: string): void {
    clearTimeout(this.doubt)
    this.doubt = 0
    let n: number
    let m: ToPhone
    try {
      const whole = this.parts.take(text)
      if (whole === null) return this.tell()
      ;({ n, m } = unframe<ToPhone>(whole))
    } catch {
      return this.drop()
    }
    if (m.t === 'ready') return this.greet(m)
    if (m.t === 'got') return this.out.read(m.n)
    // Sent again after a drop: already read.
    if (n <= this.got) return
    this.got = n
    this.tell()
    if (m.t === 'ok' || m.t === 'err') {
      const c = this.calls.get(m.id)
      this.calls.delete(m.id)
      if (m.t === 'ok') c?.resolve(m.v)
      else c?.reject(new Error(m.message))
      return
    }
    this.on.message(m)
  }

  /** What was read, and that this page is still here. */
  private tell(): void {
    this.telling ||= window.setTimeout(() => {
      this.telling = 0
      this.now({ t: 'got', n: this.got })
    }, GOT_MS)
  }

  private greet(r: Ready): void {
    this.ready = r
    this.seat = r.seat
    this.tries = 0
    const first = !this.met
    this.met = true
    if (r.back || first) this.out.read(r.heard)
    else {
      // A new line: the numbers start over, and nobody answers the old calls any more.
      this.out = new Outbox()
      this.got = 0
      this.fail('A conexão com o computador recomeçou no meio deste pedido. Confira se ele foi feito antes de repetir.')
    }
    for (const f of this.out.again()) this.send(f)
    this.on.ready(r)
    this.on.state(r.back || first ? 'online' : 'lost')
    this.now({ t: 'seen', on: document.visibilityState === 'visible' })
  }

  private fail(why: string): void {
    const calls = [...this.calls.values()]
    this.calls.clear()
    for (const c of calls) c.reject(new Error(why))
  }
}
