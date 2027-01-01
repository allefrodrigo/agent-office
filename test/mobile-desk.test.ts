import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileDesk, type MobileDeps } from '../src/main/mobile'
import { MobileStore } from '../src/main/mobile/store'
import { Tailscale } from '../src/main/remote/tailscale'
import type { OfficeEvent } from '../src/shared/types'

const PORT = 47611
const SITE = `mac.rede.ts.net:${PORT}`

interface Serve {
  TCP?: Record<string, unknown>
  Web?: Record<string, { Handlers: Record<string, { Proxy?: string; Path?: string }> }>
  AllowFunnel?: Record<string, boolean>
}

/** A `tailscale` that remembers what it publishes. */
function cli(over: Record<string, () => { code?: number; out?: string; err?: string } | Promise<{ code?: number }>> = {}, state = 'Running') {
  const calls: string[] = []
  let serve: Serve = {}
  const answer = (args: string[]) => {
    if (args.join(' ') === 'serve status --json') return JSON.stringify(serve)
    if (args.at(-1) === 'off') serve = {}
    else if (args[0] === 'serve') serve = { TCP: { [PORT]: { HTTPS: true } }, Web: { [SITE]: { Handlers: { '/': { Proxy: args.at(-1) } } } } }
    return args[0] === 'status' ? JSON.stringify({ BackendState: state, Self: { UserID: 7, HostName: 'mac', DNSName: 'Mac.rede.ts.net.' } }) : ''
  }
  const ts = new Tailscale(
    'darwin',
    async (args) => {
      const line = args.join(' ')
      calls.push(line)
      for (const [k, f] of Object.entries(over)) if (line.startsWith(k)) return { code: 0, out: '', err: '', ...(await f()) }
      return { code: 0, out: answer(args), err: '' }
    },
    (args) => (calls.push(args.join(' ')), answer(args)),
  )
  return { ts, calls, set: (v: Serve) => (serve = v), get: () => serve }
}
const to = (target: string): Serve => ({ Web: { [SITE]: { Handlers: { '/': { Proxy: target } } } } })

describe('o endereço HTTPS no Tailscale', () => {
  it('publica, troca a própria porta e confere o que ficou', async () => {
    const { ts, calls } = cli()
    const noted: string[] = []
    expect(await ts.publishWeb(PORT, 5001, [], (t) => noted.push(t))).toBe('http://127.0.0.1:5001')
    expect(await ts.publishWeb(PORT, 5001, [], (t) => noted.push(t))).toBe('http://127.0.0.1:5001')
    expect(await ts.publishWeb(PORT, 5002, ['http://127.0.0.1:5001'])).toBe('http://127.0.0.1:5002')
    expect(noted).toEqual(['http://127.0.0.1:5001'])
    expect(calls.filter((c) => c.startsWith('serve --bg'))).toEqual([1, 2].map((n) => `serve --bg --yes --https=${PORT} http://127.0.0.1:500${n}`))
  })

  it('nunca mexe no que é de outro programa', async () => {
    const others: Serve[] = [to('http://127.0.0.1:3000'), { TCP: { [PORT]: { TCPForward: '127.0.0.1:3000' } } }, { Web: { [SITE]: { Handlers: { '/': { Path: '/Users/x' } } } } }, { Web: { [SITE]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:5001' }, '/outro': { Proxy: 'http://127.0.0.1:3000' } } } } }]
    for (const other of others) {
      const { ts, calls, set } = cli()
      set(other)
      expect(await ts.publishWeb(PORT, 5002, ['http://127.0.0.1:5001']), JSON.stringify(other)).toBeNull()
      expect(ts.info.error).toContain('outro programa')
      expect(await ts.unpublishWeb(PORT, ['http://127.0.0.1:5001'])).toBe(true)
      expect(calls.every((c) => c === 'serve status --json')).toBe(true)
    }
  })

  it('recusa uma porta aberta para a internet (Funnel)', async () => {
    const { ts, calls, set } = cli()
    set({ ...to('http://127.0.0.1:5001'), AllowFunnel: { [SITE]: true } })
    expect(await ts.publishWeb(PORT, 5001, ['http://127.0.0.1:5001'])).toBeNull()
    expect(ts.info.error).toContain(`tailscale funnel --https=${PORT} off`)
    expect(calls).toEqual(['serve status --json'])
    // O Funnel de outra porta não é desta conversa.
    set({ AllowFunnel: { 'mac.rede.ts.net:443': true } })
    expect(await ts.publishWeb(PORT, 5001)).toBe('http://127.0.0.1:5001')
  })

  it('explica o que falta: HTTPS desligado, permissão, Tailscale mudo', async () => {
    const off = cli({ 'serve --bg': () => ({ code: 1, err: 'Serve is not enabled\n https://login.tailscale.com/f/serve?node=abc\n' }) })
    expect(await off.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(off.ts.info.link).toBe('https://login.tailscale.com/f/serve?node=abc')
    const denied = cli({ 'serve --bg': () => ({ code: 1, err: 'Access denied: serve config denied' }) })
    await denied.ts.publishWeb(PORT, 5001)
    expect(denied.ts.info.error).toContain('--operator=$USER')
    const mute = cli({ 'serve status': () => ({ code: 1 }) })
    expect(await mute.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(mute.calls).toEqual(['serve status --json'])
    expect(await mute.ts.unpublishWeb(PORT, ['http://127.0.0.1:5001'])).toBe(false)
  })
})

const desks: MobileDesk[] = []
afterEach(() => {
  for (const d of desks.splice(0)) d.stop()
  vi.useRealTimers()
})

function desk(tail = cli(), over: Partial<MobileDeps> = {}, store = new MobileStore(mkdtempSync(join(tmpdir(), 'celular-')))) {
  const events: OfficeEvent[] = []
  const d = new MobileDesk({ store, tailscale: tail.ts, port: PORT, files: async () => null, channels: { call: () => undefined, send: () => undefined }, floors: () => [], broadcast: (e) => events.push(e), ...over })
  desks.push(d)
  return { d, store, events, tail }
}

describe('Ativar mobile', () => {
  it('desligado, não abre porta nem chama o Tailscale', () => {
    const { d, tail, events } = desk()
    d.start()
    expect([tail.calls, events]).toEqual([[], []])
    expect(d.state()).toEqual({ on: false, starting: false, phones: [] })
    expect(() => d.offer()).toThrow()
  })

  it('liga, mostra o endereço e o QR; desliga e tira do ar', async () => {
    const { d, store, tail, events } = desk()
    const s = await d.enable(true)
    expect(s).toMatchObject({ on: true, starting: false, url: `https://${SITE}` })
    expect(store.published?.targets).toHaveLength(1)
    const o = d.offer()
    expect(o.code).toMatch(/^[2-9A-HJ-NP-Z]{12}$/)
    expect(o.url).toBe(`https://${SITE}/#${o.code}`)
    expect(d.offer().code).not.toBe(o.code)
    // O código só vai para a janela que pediu, nunca para todo mundo.
    expect(JSON.stringify(events)).not.toContain(o.code)
    expect((await d.enable(false)).url).toBeUndefined()
    expect([tail.get(), store.published]).toEqual([{}, undefined])
    expect(events.at(-1)).toMatchObject({ type: 'mobile', mobile: { on: false } })
  })

  it('ligar e desligar depressa não deixa o endereço no ar', async () => {
    const { d, store, tail } = desk(cli({ 'serve --bg': () => new Promise((r) => setTimeout(() => r({ code: 1 }), 20)) }))
    void d.enable(true)
    void d.enable(false)
    void d.enable(true)
    await d.enable(false)
    expect([d.state().on, d.state().url, tail.get(), store.published]).toEqual([false, undefined, {}, undefined])
  })

  it('o app fecha: tira do ar; se não deu, a próxima abertura sabe que a porta é dela', async () => {
    const a = desk()
    await a.d.enable(true)
    a.d.stop()
    expect([a.tail.get(), a.store.published, a.store.on]).toEqual([{}, undefined, true])

    // Caiu sem fechar: o endereço velho ficou publicado.
    const tail = cli()
    const dir = mkdtempSync(join(tmpdir(), 'celular-'))
    const old = new MobileStore(dir)
    old.on = true
    old.published = { port: PORT, targets: ['http://127.0.0.1:5001'] }
    tail.set(to('http://127.0.0.1:5001'))
    const b = desk(tail, {}, new MobileStore(dir))
    b.d.start()
    await vi.waitFor(() => expect(b.d.state().url).toBe(`https://${SITE}`))
    expect(tail.get()).not.toEqual(to('http://127.0.0.1:5001'))
  })

  it('o app fecha no meio da publicação: a anotação fica, e a próxima abertura sabe que a porta é dela', async () => {
    let free = () => undefined as void
    const { d, store } = desk(cli({ 'serve --bg': () => new Promise((r) => (free = () => r({ code: 0 }))) }))
    void d.enable(true)
    await vi.waitFor(() => expect(store.published).toBeDefined())
    d.stop()
    free()
    await new Promise((r) => setTimeout(r, 20))
    expect(store.published?.targets).toHaveLength(1)
  })

  it('sem Tailscale, diz o que fazer e tenta de novo sozinho', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let up = false
    const tail = cli({ 'status --json': () => ({ out: JSON.stringify(up ? { BackendState: 'Running', Self: { UserID: 7, HostName: 'mac', DNSName: 'mac.rede.ts.net.' } } : { BackendState: 'Stopped' }) }) })
    const { d } = desk(tail)
    expect(await d.enable(true)).toMatchObject({ on: true, error: expect.stringContaining('desligado') })
    expect(() => d.offer()).toThrow(/desligado/)
    up = true
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(d.state().url).toBe(`https://${SITE}`))
  })

  it('avisa só os celulares que pediram e não estão olhando', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 410 }))
    const { d, store } = desk(cli(), { send })
    const sub = { endpoint: 'https://web.push.apple.com/abc', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }
    const { id } = store.add('A')
    store.add('B')
    store.setPush(id, sub)
    const n = { title: 'Ada', body: 'terminou', tag: 'a' }
    d.notify(n)
    expect(send).not.toHaveBeenCalled()
    await d.enable(true)
    d.notify(n)
    expect(send).toHaveBeenCalledTimes(1)
    // 410: o celular desligou os avisos.
    await vi.waitFor(() => expect(d.state().phones.map((p) => p.push)).toEqual([false, false]))
  })
})
