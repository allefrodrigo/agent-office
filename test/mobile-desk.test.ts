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
  Foreground?: Record<string, Serve>
}

const STATUS = 'serve status --json'
const to = (target: string): Serve => ({ TCP: { [PORT]: { HTTPS: true } }, Web: { [SITE]: { Handlers: { '/': { Proxy: target } } } } })

/** A `tailscale` whose `serve` publishes while it runs, as the real one does. `says` = it writes this and publishes nothing. */
function cli(over: Record<string, () => { code?: number; out?: string } | Promise<{ code?: number; out?: string }>> = {}, { says, delay = 0 }: { says?: string; delay?: number } = {}) {
  const calls: string[] = []
  let saved: Serve = {}
  const running = new Map<string, { config: Serve; end(): void }>()
  const all = (): Serve => (running.size ? { ...saved, Foreground: Object.fromEntries([...running].map(([id, r]) => [id, r.config])) } : saved)
  const answer = (args: string[]) => (args[0] === 'status' ? JSON.stringify({ BackendState: 'Running', Self: { UserID: 7, HostName: 'mac', DNSName: 'Mac.rede.ts.net.' } }) : args.join(' ') === STATUS ? JSON.stringify(all()) : '')
  let n = 0
  const ts = new Tailscale(
    'darwin',
    async (args) => {
      const line = args.join(' ')
      calls.push(line)
      for (const [k, f] of Object.entries(over)) if (line.startsWith(k)) return { code: 0, out: '', err: '', ...(await f()) }
      return { code: 0, out: answer(args), err: '' }
    },
    (args) => (calls.push(args.join(' ')), answer(args)),
    (args) => {
      const id = `sessao-${++n}`
      calls.push(args.join(' '))
      let end = () => undefined as void
      const ended = new Promise<void>((r) => (end = () => (clearTimeout(soon), running.delete(id), r())))
      const soon = setTimeout(() => !says && running.set(id, { config: to(args.at(-1)!), end }), delay)
      if (says && !says.includes('https://')) setTimeout(() => end(), 1)
      return { said: () => says ?? '', stop: () => end(), ended }
    },
    1,
  )
  return { ts, calls, set: (v: Serve) => (saved = v), get: all, held: () => [...running.values()].map((r) => Object.values(r.config.Web!)[0].Handlers['/'].Proxy), crash: () => running.forEach((r) => r.end()), leftover: (id: string, v: Serve) => running.set(id, { config: v, end: () => undefined }), forget: (id: string) => running.delete(id) }
}
const served = (c: { calls: string[] }) => c.calls.filter((l) => l.startsWith('serve') && l !== STATUS)

describe('o endereço HTTPS no Tailscale', () => {
  it('publica só enquanto o app vive, troca a porta e confere o que ficou', async () => {
    const c = cli()
    expect(await c.ts.publishWeb(PORT, 5001)).toBe('http://127.0.0.1:5001')
    expect(await c.ts.publishWeb(PORT, 5001)).toBe('http://127.0.0.1:5001')
    expect(await c.ts.publishWeb(PORT, 5002)).toBe('http://127.0.0.1:5002')
    expect(c.held()).toEqual(['http://127.0.0.1:5002'])
    // `--bg` deixaria o endereço no ar depois do app.
    expect(served(c)).toEqual([1, 2].map((n) => `serve --yes --https=${PORT} http://127.0.0.1:500${n}`))
    expect(await c.ts.unpublishWeb(PORT)).toBe(true)
    expect(c.get()).toEqual({})
  })

  it('nunca mexe no que é de outro programa', async () => {
    const others: Serve[] = [
      to('http://127.0.0.1:3000'),
      { TCP: { [PORT]: { TCPForward: '127.0.0.1:3000' } } },
      { Web: { [SITE]: { Handlers: { '/': { Path: '/Users/x' } } } } },
      { Web: { [SITE]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:5001' }, '/outro': { Proxy: 'http://127.0.0.1:3000' } } } } },
      { Foreground: { alguem: to('http://127.0.0.1:3000') } },
    ]
    for (const other of others) {
      const { ts, calls, set } = cli()
      set(other)
      expect(await ts.publishWeb(PORT, 5002), JSON.stringify(other)).toBeNull()
      expect(ts.info.error).toContain('outro programa')
      expect(await ts.unpublishWeb(PORT)).toBe(true)
      ts.unpublishWebNow(PORT)
      expect(calls.every((l) => l === STATUS)).toBe(true)
    }
  })

  it('espera sair a publicação de um app que acabou de cair', async () => {
    const c = cli()
    c.leftover('velha', to('http://127.0.0.1:4999'))
    setTimeout(() => c.forget('velha'), 5)
    expect(await c.ts.publishWeb(PORT, 5001)).toBe('http://127.0.0.1:5001')
  })

  it('recusa uma porta aberta para a internet (Funnel), antes e depois de publicar', async () => {
    const c = cli()
    c.set({ AllowFunnel: { [SITE]: true } })
    expect(await c.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(c.ts.info.error).toContain(`tailscale funnel --https=${PORT} off`)
    expect(c.calls).toEqual([STATUS])
    // O Funnel de outra porta não é desta conversa.
    c.set({ AllowFunnel: { 'mac.rede.ts.net:443': true } })
    expect(await c.ts.publishWeb(PORT, 5001)).toBe('http://127.0.0.1:5001')
    c.set({ AllowFunnel: { [SITE]: true } })
    expect(await c.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(c.held()).toEqual([])
  })

  it('explica o que falta: HTTPS desligado, permissão, Tailscale mudo', async () => {
    const off = cli({}, { says: 'Serve is not enabled\n https://login.tailscale.com/f/serve?node=abc\n' })
    expect(await off.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(off.ts.info.link).toBe('https://login.tailscale.com/f/serve?node=abc')
    const denied = cli({}, { says: 'Access denied: serve config denied' })
    expect(await denied.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(denied.ts.info.error).toContain('--operator=$USER')
    const mute = cli({ 'serve status': () => ({ code: 1 }) })
    expect(await mute.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(mute.calls).toEqual([STATUS])
  })

  it('avisa quando o endereço sai do ar sozinho, e só então', async () => {
    const c = cli()
    const gone = vi.fn()
    await c.ts.publishWeb(PORT, 5001, gone)
    await c.ts.unpublishWeb(PORT)
    await c.ts.publishWeb(PORT, 5001, gone)
    expect(gone).not.toHaveBeenCalled()
    c.crash()
    await vi.waitFor(() => expect(gone).toHaveBeenCalledOnce())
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
    const { d, tail, events } = desk()
    const s = await d.enable(true)
    expect(s).toMatchObject({ on: true, starting: false, url: `https://${SITE}` })
    expect(tail.held()).toHaveLength(1)
    const o = d.offer()
    expect(o.code).toMatch(/^[2-9A-HJ-NP-Z]{12}$/)
    expect(o.url).toBe(`https://${SITE}/#${o.code}`)
    expect(d.offer().code).not.toBe(o.code)
    // O código só vai para a janela que pediu, nunca para todo mundo.
    expect(JSON.stringify(events)).not.toContain(o.code)
    expect((await d.enable(false)).url).toBeUndefined()
    expect(tail.get()).toEqual({})
    expect(events.at(-1)).toMatchObject({ type: 'mobile', mobile: { on: false } })
  })

  it('ligar e desligar depressa não deixa o endereço no ar', async () => {
    const { d, tail } = desk(cli({}, { delay: 20 }))
    void d.enable(true)
    void d.enable(false)
    void d.enable(true)
    await d.enable(false)
    expect([d.state().on, d.state().url, tail.get()]).toEqual([false, undefined, {}])
  })

  it('o app fecha, mesmo no meio da publicação: o endereço sai junto', async () => {
    const a = desk()
    await a.d.enable(true)
    a.d.stop()
    expect([a.tail.get(), a.store.on]).toEqual([{}, true])

    const b = desk(cli({}, { delay: 300 }))
    void b.d.enable(true)
    await vi.waitFor(() => expect(served(b.tail)).toHaveLength(1), { interval: 5 })
    b.d.stop()
    await new Promise((r) => setTimeout(r, 350))
    expect([b.tail.get(), b.d.state().url]).toEqual([{}, undefined])

    // Saindo antes de o `serve` começar, ele nem começa.
    const c = desk()
    const opening = c.d.enable(true)
    c.d.stop()
    await opening
    expect([served(c.tail), c.tail.get()]).toEqual([[], {}])
    c.tail.ts.unpublishWebNow(PORT)
    expect(await c.tail.ts.publishWeb(PORT, 5001)).toBeNull()
    expect(served(c.tail)).toEqual([])
  })

  /** Somebody still answers at the local port the address points to. */
  const answers = (target: string) =>
    fetch(target).then(
      (r) => r.status,
      () => null,
    )

  it('a porta local só fica livre depois que o Tailscale larga o endereço', async () => {
    let mute = false
    const tail = cli({ 'serve status': () => (mute ? { code: 1 } : { out: JSON.stringify(tail.get()) }) })
    const { d } = desk(tail)
    await d.enable(true)
    const target = tail.held()[0]!
    mute = true
    // O Tailscale não confirmou: a porta continua nossa, e não atende ninguém.
    await d.enable(false)
    expect(await answers(target)).toBe(403)
    mute = false
    await d.enable(false)
    expect(await answers(target)).toBeNull()
  })

  it('o Tailscale fechou e voltou: publica de novo sozinho', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const { d, tail } = desk()
    await d.enable(true)
    tail.crash()
    await vi.waitFor(() => expect(d.state()).toMatchObject({ on: true, starting: true }))
    expect(d.state().url).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(d.state().url).toBe(`https://${SITE}`))
    expect(tail.held()).toHaveLength(1)
  })

  it('sem Tailscale, diz o que fazer e tenta de novo sozinho', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    let up = false
    const tail = cli({ 'status --json': () => ({ out: JSON.stringify(up ? { BackendState: 'Running', Self: { UserID: 7, HostName: 'mac', DNSName: 'mac.rede.ts.net.' } } : { BackendState: 'Stopped' }) }) })
    const { d } = desk(tail)
    expect(await d.enable(true)).toMatchObject({ on: true, error: expect.stringContaining('desligado') })
    expect(() => d.offer()).toThrow(/desligado/)
    up = true
    await vi.advanceTimersByTimeAsync(60_000)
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
