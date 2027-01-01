import { randomBytes } from 'node:crypto'
import { connect, createServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { LINE, MOBILE_LIMITS, type FromPhone, type ToPhone } from '../src/shared/mobile'
import { door, ORIGIN, type Door } from './helpers/mobile'

// The phone's end of the line (renderer/src/mobile/line.ts) against the real door, with the few
// browser pieces it touches made by hand. Typed here: that file is checked with the browser's types.
interface PhoneLine {
  open(): void
  online: boolean
  call(method: string, args: unknown[]): Promise<unknown>
  say(m: FromPhone): void
}
type Make = new (url: string, on: { message(m: ToPhone): void; state(s: string): void; ready(r: { back: boolean }): void; refused(): void }) => PhoneLine
const { Line } = await vi.importActual<{ Line: Make }>('../src/renderer/src/mobile/line')

let d: Door
let cookie = ''
let sockets: WebSocket[] = []
let visible = true
/** O navegador não ouve nada do que chega. */
let deaf = false
/** Quantas vezes o relógio da página anda mais depressa. */
let speed = 1
/** Por onde a página chega ao computador, quando não é direto. */
let through = 0
/** O que a página disse, fora pedidos. */
let said: string[] = []
const lines: PhoneLine[] = []
let heard: Record<string, (() => void)[]> = {}
const fire = (name: string) => heard[name]?.forEach((f) => f())
const look = (on: boolean) => {
  visible = on
  fire('visibilitychange')
}

beforeEach(async () => {
  d = await door()
  cookie = d.known().cookie
  sockets = []
  visible = true
  deaf = false
  speed = 1
  through = 0
  said = []
  heard = {}
  const listen = (name: string, f: () => void) => void (heard[name] ??= []).push(f)
  vi.stubGlobal('document', { addEventListener: listen, get visibilityState() { return visible ? 'visible' : 'hidden' } })
  vi.stubGlobal('window', { addEventListener: listen, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms / speed) })
  vi.stubGlobal('fetch', async (path: string) => ({ status: (await d.http(path, { method: 'HEAD', headers: { Cookie: cookie } })).status }))
  vi.stubGlobal(
    'WebSocket',
    class extends WebSocket {
      constructor(url: string) {
        super(url.replace(ORIGIN.replace('https', 'wss'), `ws://127.0.0.1:${through || d.port}`), { headers: { Host: new URL(ORIGIN).host, Origin: ORIGIN, Cookie: cookie } })
        // Como no navegador: um erro sem ninguém ouvindo não derruba a página.
        this.on('error', () => undefined)
        sockets.push(this)
      }
      send(data: unknown): void {
        said.push(String(data).slice(0, 40))
        super.send(data as string)
      }
      emit(name: string | symbol, ...a: unknown[]): boolean {
        return deaf && name === 'message' ? true : super.emit(name, ...a)
      }
    },
  )
})
afterEach(() => {
  // A page does not close its line; here it stops trying before the next test.
  for (const l of lines.splice(0)) Object.assign(l, { closed: true })
  d.server.stop()
  for (const s of sockets) s.terminate()
  vi.unstubAllGlobals()
})

function phone() {
  const seen = { states: [] as string[], back: [] as boolean[], messages: [] as ToPhone[], refused: 0 }
  const line = new Line(`${ORIGIN.replace('https', 'wss')}/line`, {
    message: (m) => void seen.messages.push(m),
    state: (s) => void seen.states.push(s),
    ready: (r) => void seen.back.push(r.back),
    refused: () => void seen.refused++,
  })
  lines.push(line)
  line.open()
  return { line, seen, up: () => vi.waitFor(() => expect(line.online).toBe(true), 4_000), down: () => vi.waitFor(() => expect(line.online).toBe(false), 4_000) }
}
const cut = () => sockets.at(-1)!.terminate()

describe('o celular na linha', () => {
  it('a queda no meio de um pedido não perde a resposta nem repete o pedido', async () => {
    const p = phone()
    await p.up()
    let free = (_: string) => undefined as void
    d.handlers.send = () => new Promise<string>((r) => (free = r))
    const r = p.line.call('send', ['a1', 'faça'])
    await vi.waitFor(() => expect(d.calls).toHaveLength(1))
    cut()
    await p.down()
    free('feito')
    d.server.event({ type: 'power', onBattery: true })
    expect(await r).toBe('feito')
    await vi.waitFor(() => expect(p.seen.messages).toEqual([{ t: 'ev', e: { type: 'power', onBattery: true } }]))
    expect(d.calls).toHaveLength(1)
    expect([p.seen.states, p.seen.back]).toEqual([['online', 'offline', 'online'], [false, true]])
  })

  it('o que se pede sem sinal sai quando ele volta, na ordem e uma vez', async () => {
    const p = phone()
    await p.up()
    d.handlers.send = (_id: string, text: string) => text
    cut()
    await p.down()
    const all = ['um', 'dois', 'três'].map((t) => p.line.call('send', ['a1', t]))
    expect(await Promise.all(all)).toEqual(['um', 'dois', 'três'])
    expect(d.calls.map((c) => c.args[1])).toEqual(['um', 'dois', 'três'])
  })

  it('dez quedas seguidas, com pedidos e eventos no meio: tudo chega uma vez', async () => {
    const p = phone()
    await p.up()
    d.handlers.send = (_id: string, n: number) => n
    const asked: Promise<unknown>[] = []
    for (let i = 0; i < 10; i++) {
      for (let k = 0; k < 5; k++) asked.push(p.line.call('send', ['a', i * 5 + k]))
      d.server.event({ type: 'bot:open', threadId: `t${i}` } as never)
      if (i % 2) await new Promise((r) => setTimeout(r, 5))
      cut()
      await p.up()
    }
    expect(await Promise.all(asked)).toEqual(Array.from({ length: 50 }, (_, i) => i))
    expect(d.calls.map((c) => c.args[1])).toEqual(Array.from({ length: 50 }, (_, i) => i))
    await vi.waitFor(() => expect(p.seen.messages.map((m) => (m as { e: { threadId: string } }).e.threadId)).toEqual(Array.from({ length: 10 }, (_, i) => `t${i}`)))
  })

  it('o app reiniciou: o pedido antigo avisa, e os novos funcionam', async () => {
    const p = phone()
    await p.up()
    d.handlers.send = () => new Promise(() => undefined)
    const r = p.line.call('send', ['a1', 'faça'])
    const said = expect(r).rejects.toThrow(/Confira se ele foi feito/)
    await vi.waitFor(() => expect(d.calls).toHaveLength(1))
    // Outro servidor, com o mesmo celular conhecido.
    const before = d
    d = await door({ store: before.store })
    before.server.stop()
    await said
    expect(p.seen.states.at(-1)).toBe('lost')
    d.handlers.getState = () => 'agora'
    expect(await p.line.call('getState', [])).toBe('agora')
  })

  it('o computador recomeçou e o "pronto" se perdeu: o celular volta ouvindo, e não surdo', async () => {
    const p = phone()
    await p.up()
    for (let i = 0; i < 5; i++) d.server.event({ type: 'power', onBattery: true })
    await vi.waitFor(() => expect(p.seen.messages).toHaveLength(5))
    deaf = true
    const before = d
    d = await door({ store: before.store })
    before.server.stop()
    await vi.waitFor(() => expect(d.server.online(before.store.phones()[0].id)).toBe(true), 4_000)
    cut()
    deaf = false
    await vi.waitFor(() => expect(p.seen.states.at(-1)).toBe('lost'), 6_000)
    d.server.event({ type: 'power', onBattery: false })
    await vi.waitFor(() => expect(p.seen.messages.at(-1)).toEqual({ t: 'ev', e: { type: 'power', onBattery: false } }))
  })

  it('numa rede lenta, a foto grande chega sem a linha parecer morta', async () => {
    // O relógio da página anda 20 vezes mais depressa: 6 s sem resposta viram 0,3 s.
    speed = 20
    d.server.stop()
    d = await door({ store: d.store, now: () => Date.now() * 20 })
    const slow = createServer((a) => {
      const b = connect(d.port, '127.0.0.1')
      for (const [from, to] of [[a, b], [b, a]]) {
        from.on('error', () => undefined)
        from.on('close', () => to.destroy())
        from.on('data', (x) => {
          from.pause()
          to.write(x)
          // 64 KB por décimo de segundo, no máximo.
          setTimeout(() => from.resume(), (x.length / 65_536) * 100)
        })
      }
    })
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r))
    through = (slow.address() as { port: number }).port
    try {
      const p = phone()
      await p.up()
      d.handlers.send = (_id: string, text: string) => text
      // Como uma foto: não encolhe no caminho.
      const photo = randomBytes(600_000).toString('base64')
      const r = p.line.call('send', ['a1', photo])
      const looking = setInterval(() => look(true), 50)
      const back = await r
      clearInterval(looking)
      expect(back === photo).toBe(true)
      expect([sockets.length, p.seen.states]).toEqual([1, ['online']])
      // Na volta, a página avisa a cada pedaço que continua ali: o computador derruba quem se cala.
      expect(said.filter((f) => f.includes('"got"')).length).toBeGreaterThan(5)
    } finally {
      slow.close()
    }
  })

  it('esquecido pelo computador: para de tentar e volta à página do código', async () => {
    const p = phone()
    await p.up()
    const waiting = expect(p.line.call('getState', []).then(() => p.line.call('nunca', []))).rejects.toThrow()
    const { id } = d.store.phones()[0]
    d.store.remove(id)
    d.server.drop(id)
    await vi.waitFor(() => expect(p.seen.refused).toBe(1))
    await waiting
    const count = sockets.length
    await new Promise((r) => setTimeout(r, 400))
    expect(sockets).toHaveLength(count)
    await expect(p.line.call('getState', [])).rejects.toThrow(/não está mais conectado/)
  })

  it('esquecido enquanto estava longe: descobre ao voltar', async () => {
    const p = phone()
    await p.up()
    d.store.remove(d.store.phones()[0].id)
    cut()
    await vi.waitFor(() => expect(p.seen.refused).toBe(1), 4_000)
  })

  it('a aba que deu lugar a outra espera alguém olhar para ela', async () => {
    const first = phone()
    await first.up()
    const old = sockets[0]
    for (let i = 0; i < MOBILE_LIMITS.tabs; i++) await phone().up()
    await first.down()
    const count = sockets.length
    await new Promise((r) => setTimeout(r, 600))
    expect([old.readyState, sockets.length]).toEqual([WebSocket.CLOSED, count])
    look(true)
    await first.up()
    expect(LINE.crowded).toBe(4005)
  })

  it('o computador sabe se o escritório está na tela do celular', async () => {
    const p = phone()
    await p.up()
    const { id } = d.store.phones()[0]
    await vi.waitFor(() => expect(d.server.watching(id)).toBe(true))
    look(false)
    await vi.waitFor(() => expect(d.server.watching(id)).toBe(false))
    expect(d.server.online(id)).toBe(true)
    look(true)
    await vi.waitFor(() => expect(d.server.watching(id)).toBe(true))
  })
})
