import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageBox, openPaths, savePath } from '../src/main/native'
import { systemOf, tailnetAddress } from '../src/main/mobile/server'
import { encode, frame, LINE, MOBILE_LIMITS, pieces } from '../src/shared/mobile'
import { CODE, door, ORIGIN, type Door } from './helpers/mobile'

const open: Door[] = []
const make = async (over: Parameters<typeof door>[0] = {}) => {
  const d = await door(over)
  open.push(d)
  return d
}
afterEach(() => {
  for (const d of open.splice(0)) d.server.stop()
})
const pair = (d: Door, code: string, headers: Record<string, string | undefined> = {}) => d.http('/pair', { method: 'POST', headers, body: JSON.stringify({ code }) })

describe('antes do código', () => {
  it('quem chega só vê a página do código, sem nada do escritório', async () => {
    const d = await make()
    const r = await d.http('/')
    expect(r.status).toBe(200)
    expect(r.text).toContain('Abrir o escritório neste celular')
    expect(r.text).not.toContain('<p>escritório</p>')
    expect(r.headers['content-security-policy']).toMatch(/default-src 'none'; script-src 'sha256-/)
    expect(r.headers['set-cookie']).toBeUndefined()
    for (const path of ['/mobile.html', '/assets/a.js', '/index.html', '/media/%2Fetc%2Fpasswd', '/get/abc', '/line', '/src/main.ts']) expect((await d.http(path)).status, path).toBe(401)
    for (const path of ['/mobile/icon-192.png', '/manifest.webmanifest', '/sw.js']) expect((await d.http(path)).status, path).toBe(200)
  })

  it('só responde pelo próprio endereço (DNS rebinding)', async () => {
    const d = await make()
    const { cookie } = d.known()
    for (const Host of ['127.0.0.1', `127.0.0.1:${d.port}`, 'evil.com', 'mac.rede.ts.net', 'mac.rede.ts.net:47610']) expect((await d.http('/', { headers: { Host, Cookie: cookie } })).status, Host).toBe(421)
  })

  it('o código abre uma vez só, com uma chave que o JavaScript não lê', async () => {
    const d = await make()
    d.server.offer(CODE)
    const r = await pair(d, CODE, { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' })
    expect(r.status).toBe(200)
    const cookie = r.headers['set-cookie']![0]
    expect(cookie).toMatch(/^__Host-agent-office=[a-f0-9]{16}\.[\w-]{43}; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Strict$/)
    expect(d.deps.paired).toHaveBeenCalledWith('iPhone')
    const office = await d.http('/', { headers: { Cookie: cookie.split(';')[0] } })
    expect(office.text).toBe('<p>escritório</p>')
    expect(office.headers['content-security-policy']).toContain(`connect-src 'self' wss://mac.rede.ts.net:47611;`)
    expect(office.headers['cache-control']).toBe('no-store')
    // A mesma página pelo outro endereço sai com a mesma proteção.
    const again = await d.http('/mobile.html', { headers: { Cookie: cookie.split(';')[0] } })
    expect([again.headers['content-security-policy'], again.headers['cache-control']]).toEqual([office.headers['content-security-policy'], 'no-store'])
    expect((await pair(d, CODE)).status).toBe(410)
  })

  it('cinco erros queimam o código, mesmo com o certo em seguida', async () => {
    const d = await make()
    d.server.offer(CODE)
    const tries = []
    for (let i = 0; i < MOBILE_LIMITS.tries; i++) tries.push((await pair(d, 'ZZZZZZZZZZZZ')).status)
    expect(tries).toEqual([403, 403, 403, 403, 410])
    expect((await pair(d, CODE)).status).toBe(410)
    expect(d.store.phones()).toEqual([])
  })

  it('tentativas ao mesmo tempo não ganham chances a mais', async () => {
    const d = await make({ who: () => new Promise((r) => setTimeout(() => r({ name: 'x' }), 20)) })
    d.server.offer(CODE)
    const all = await Promise.all([...Array.from({ length: 12 }, () => 'ZZZZZZZZZZZZ'), CODE].map((c) => pair(d, c, { 'X-Forwarded-For': '100.64.1.1' })))
    expect(all.filter((r) => r.status === 403)).toHaveLength(MOBILE_LIMITS.tries - 1)
    expect(all.at(-1)!.status).toBe(410)
  })

  it('o código certo duas vezes ao mesmo tempo põe um celular só', async () => {
    const d = await make()
    d.server.offer(CODE)
    const all = await Promise.all([pair(d, CODE), pair(d, CODE)])
    expect(all.map((r) => r.status).sort()).toEqual([200, 410])
    expect(d.store.phones()).toHaveLength(1)
  })

  it('o código vence em 5 minutos, e some se a pessoa cancela', async () => {
    let at = 1_000_000
    const d = await make({ now: () => at })
    expect(d.server.offer(CODE)).toBe(at + 300_000)
    at += 300_001
    expect((await pair(d, CODE)).status).toBe(410)
    d.server.offer(CODE)
    d.server.cancelOffer()
    expect((await pair(d, CODE)).status).toBe(410)
  })

  it('outro site não consegue tentar', async () => {
    const d = await make()
    d.server.offer(CODE)
    for (const Origin of [undefined, 'null', 'https://evil.com', 'https://mac.rede.ts.net', 'http://mac.rede.ts.net:47611']) expect((await pair(d, CODE, { Origin })).status, String(Origin)).toBe(403)
    // Recusado, não segura a conexão mandando um corpo sem fim.
    for (const path of ['/upload', '/leave', '/pair']) expect((await d.http(path, { method: 'POST', headers: { Origin: path === '/pair' ? 'null' : ORIGIN, Connection: 'keep-alive' } })).headers.connection, path).toBe('close')
    expect((await pair(d, CODE)).status).toBe(200)
  })

  it('pedido torto ou enorme não custa uma tentativa nem derruba a porta', async () => {
    const d = await make()
    d.server.offer(CODE)
    for (const body of ['', '{', '[]', '{"code":5}', JSON.stringify({ code: 'x'.repeat(5_000) })]) expect((await d.http('/pair', { method: 'POST', body })).status).toBe(400)
    expect((await pair(d, CODE)).status).toBe(200)
  })

  it('aparelho de outra pessoa no Tailscale não entra, nem com o código', async () => {
    const d = await make({ who: async (ip) => (ip === '100.64.1.1' ? { name: 'iPhone da sala' } : ip === '100.100.2.2' ? null : undefined) })
    d.server.offer(CODE)
    expect((await pair(d, CODE, { 'X-Forwarded-For': '100.100.2.2' })).status).toBe(403)
    // Só o último endereço vale: é o que o próprio Tailscale escreve.
    expect((await pair(d, CODE, { 'X-Forwarded-For': '100.64.1.1, 100.100.2.2' })).status).toBe(403)
    expect((await pair(d, CODE, { 'X-Forwarded-For': '100.64.1.1' })).status).toBe(200)
    expect(d.store.phones()[0].name).toBe('iPhone da sala')
  })

  it('o que vem da internet aberta (Funnel) para antes de qualquer página', async () => {
    const d = await make({ who: async () => undefined })
    const { cookie } = d.known()
    d.server.offer(CODE)
    for (const from of [{ 'X-Forwarded-For': '203.0.113.9' }, { 'X-Forwarded-For': '100.64.1.1, 2001:db8::1' }, { 'X-Forwarded-For': '100.64.1.1', 'Tailscale-Funnel-Request': '?1' }]) {
      expect((await d.http('/', { headers: from })).status).toBe(403)
      expect((await d.http('/', { headers: { ...from, Cookie: cookie } })).status).toBe(403)
      expect((await pair(d, CODE, from)).status).toBe(403)
      const ws = d.socket({ ...from, Cookie: cookie })
      expect(await new Promise((r) => (ws.on('unexpected-response', (_q, a) => r(a.statusCode)), ws.on('open', () => r('abriu')), ws.on('error', () => undefined)))).toBe(403)
    }
    // E o código continua valendo para quem está no Tailscale.
    expect((await pair(d, CODE, { 'X-Forwarded-For': 'fd7a:115c:a1e0::ab12' })).status).toBe(200)
    expect(['100.64.0.1', '100.127.255.254', '::ffff:100.100.1.1', 'fd7a:115c:a1e0:ab12::1'].map(tailnetAddress)).toEqual([true, true, true, true])
    expect(['100.63.0.1', '100.128.0.1', '10.0.0.1', '127.0.0.1', 'fd7a:115c:a1e1::1', '', '100.64.1.1.evil'].map(tailnetAddress)).toEqual(Array(7).fill(false))
  })

  it('a chave que vazou não abre nada no aparelho de outra pessoa', async () => {
    const d = await make({ who: async (ip) => (ip === '100.64.1.1' ? { name: 'iPhone' } : null) })
    const { id, cookie } = d.known()
    const asks: [string, string?][] = [['/'], ['/mobile.html'], ['/assets/a.js'], ['/media/%2Fa.png'], ['/get/abc'], ['/upload?id=1', 'POST'], ['/leave', 'POST'], ['/nada', 'POST']]
    for (const [path, method] of asks) expect((await d.http(path, { method, headers: { Cookie: cookie, 'X-Forwarded-For': '100.100.2.2' } })).status, path).toBe(403)
    // Nem para quem bate direto na porta, sem passar pelo Tailscale.
    for (const [path, method] of asks) expect((await d.http(path, { method, headers: { Cookie: cookie } })).status, path).toBe(403)
    expect(d.store.phones().map((p) => p.id)).toEqual([id])
    expect((await d.http('/', { headers: { Cookie: cookie, 'X-Forwarded-For': '100.64.1.1' } })).text).toBe('<p>escritório</p>')
  })

  it('pergunta ao Tailscale uma vez por aparelho, e de novo depois de um tempo', async () => {
    let at = 1_000_000
    const who = vi.fn(async (ip: string) => (ip === '100.64.1.1' ? { name: 'iPhone' } : null))
    const d = await make({ now: () => at, who })
    const { cookie } = d.known()
    const get = (ip: string) => d.http('/assets/a.js', { headers: { Cookie: cookie, 'X-Forwarded-For': ip } }).then((r) => r.status)
    expect(await Promise.all(Array.from({ length: 20 }, () => get('100.64.1.1')))).toEqual(Array(20).fill(200))
    expect(who).toHaveBeenCalledTimes(1)
    at += 30_001
    await get('100.64.1.1')
    expect(who).toHaveBeenCalledTimes(2)
    // O "não" vale menos: a pessoa pode estar trocando de conta.
    expect([await get('100.100.2.2'), await get('100.100.2.2')]).toEqual([403, 403])
    expect(who).toHaveBeenCalledTimes(3)
    at += 3_001
    await get('100.100.2.2')
    expect(who).toHaveBeenCalledTimes(4)
    // Sem chave, ninguém faz o computador trabalhar.
    await d.http('/assets/a.js', { headers: { 'X-Forwarded-For': '100.64.9.9' } })
    expect(who).toHaveBeenCalledTimes(4)
  })

  it('no máximo dez celulares', async () => {
    const d = await make()
    for (let i = 0; i < MOBILE_LIMITS.phones; i++) d.known()
    d.server.offer(CODE)
    expect((await pair(d, CODE)).status).toBe(409)
  })

  it('métodos e caminhos que não existem', async () => {
    const d = await make()
    const { cookie } = d.known()
    expect((await d.http('/', { method: 'PUT' })).status).toBe(405)
    expect((await d.http('/nada', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(404)
    expect((await d.http('/nada', { headers: { Cookie: cookie } })).status).toBe(404)
  })

  it('dá nome ao aparelho pelo sistema', () => {
    expect(['iPhone; CPU', 'iPad; CPU', 'Linux; Android 15', 'curl'].map(systemOf)).toEqual(['iPhone', 'iPad', 'Android', 'Celular'])
  })
})

describe('esquecer', () => {
  it('o computador esquece: a página cai na hora e a chave não abre mais', async () => {
    const d = await make()
    const { id, cookie } = d.known()
    const p = await d.page(cookie)
    expect(d.server.online(id)).toBe(true)
    d.store.remove(id)
    d.server.drop(id)
    expect(await p.gone()).toBe(LINE.forgotten)
    expect((await d.http('/assets/a.js', { headers: { Cookie: cookie } })).status).toBe(401)
    await expect(d.page(cookie)).rejects.toThrow()
  })

  it('o celular sai por ele mesmo', async () => {
    const d = await make()
    const { cookie } = d.known()
    const r = await d.http('/leave', { method: 'POST', headers: { Cookie: cookie } })
    expect([r.status, r.headers['set-cookie']![0]]).toEqual([200, expect.stringContaining('Max-Age=0')])
    expect(d.store.phones()).toEqual([])
  })

  it('fechado com a porta ainda presa: a página cai e ninguém entra, nem com a chave', async () => {
    const d = await make()
    const { cookie } = d.known()
    const p = await d.page(cookie)
    d.server.shut()
    expect(await p.gone()).toBe(LINE.off)
    for (const path of ['/', '/assets/a.js', '/sw.js']) expect((await d.http(path, { headers: { Cookie: cookie } })).status, path).toBe(421)
    await expect(d.page(cookie)).rejects.toThrow()
  })

  it('desligar o mobile fecha tudo', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    d.server.stop()
    expect(await p.gone()).toBe(LINE.off)
    await expect(d.http('/')).rejects.toThrow()
  })
})

describe('a linha', () => {
  const refused = (d: Door, headers: Record<string, string | undefined>, path?: string) =>
    new Promise<number>((resolve) => {
      const ws = d.socket(headers, path)
      ws.on('unexpected-response', (_q, res) => resolve(res.statusCode!))
      ws.on('open', () => resolve(0))
      ws.on('error', () => undefined)
    })

  it('só abre para um celular conhecido, na nossa página e no nosso endereço', async () => {
    const d = await make()
    const { cookie } = d.known()
    expect(await refused(d, {})).toBe(401)
    expect(await refused(d, { Cookie: '__Host-agent-office=abc.def' })).toBe(401)
    expect(await refused(d, { Cookie: cookie, Origin: 'https://evil.com' })).toBe(403)
    expect(await refused(d, { Cookie: cookie, Origin: undefined })).toBe(403)
    expect(await refused(d, { Cookie: cookie, Host: 'evil.com' })).toBe(403)
    expect(await refused(d, { Cookie: cookie }, '/outra')).toBe(403)
    expect(await refused(d, { Cookie: cookie })).toBe(0)
  })

  it('chama a função do computador e devolve o que ela disse', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    d.handlers.send = async (id: string, text: string) => ({ id, text, at: new Date(5), nada: undefined })
    expect(await p.call('send', 'a1', 'oi', [{ name: 'f.png', bytes: new Uint8Array([1, 2]) }])).toMatchObject({ t: 'ok', v: { id: 'a1', text: 'oi', at: new Date(5) } })
    expect(d.calls[0].args[2]).toEqual([{ name: 'f.png', bytes: new Uint8Array([1, 2]) }])
    d.handlers.hire = () => Promise.reject(new Error('Dê um nome.'))
    expect(await p.call('hire', {})).toMatchObject({ t: 'err', message: 'Dê um nome.' })
  })

  it('o que é só do computador não roda, mesmo pedido à mão', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    for (const m of ['mobileOffer', 'mobileEnable', 'mobileForget', 'remotePair', 'remoteOffer', 'remoteAccept', 'remoteUpdatePeer']) expect(await p.call(m), m).toMatchObject({ t: 'err', message: 'Isso só dá para fazer no computador.' })
    for (const m of ['presence', 'copyText', 'nada', '__proto__', 'constructor']) expect(await p.call(m), m).toMatchObject({ t: 'err' })
    p.say({ t: 'call', id: 900, m: 'send', a: 'texto' as unknown as unknown[] })
    await vi.waitFor(() => expect(p.of('err').some((e) => e.id === 900 && e.message === 'Pedido inválido.')).toBe(true))
    p.say({ t: 'send', m: 'mobileEnable', a: [true] })
    p.say({ t: 'send', m: 'send', a: ['a1', 'oi'] })
    p.say({ t: 'send', m: 'farWatch', a: ['x'] })
    await vi.waitFor(() => expect(d.calls).toEqual([{ method: 'farWatch', args: ['x'] }]))
  })

  it('o código que deixa entrar outro computador não sai da tela dele', async () => {
    const d = await make()
    const remote = { name: 'Mac', peers: [], offer: { code: 'SEGREDO23456', expiresAt: 9 } }
    d.handlers.remoteState = () => remote
    d.handlers.getState = () => ({ agents: [], remote })
    const p = await d.page(d.known().cookie)
    expect(await p.call('remoteState')).toMatchObject({ t: 'ok', v: { name: 'Mac', offer: null } })
    expect(await p.call('getState')).toMatchObject({ t: 'ok', v: { agents: [], remote: { name: 'Mac', offer: null } } })
    d.server.event({ type: 'remote', remote } as never)
    expect(await p.wait('ev')).toMatchObject({ e: { type: 'remote', remote: { name: 'Mac', offer: null } } })
    expect(JSON.stringify(p.read)).not.toContain('SEGREDO')
    expect(remote.offer.code).toBe('SEGREDO23456')
  })

  it('o computador sabe qual página chamou, e quando ela se foi de vez', async () => {
    const left = vi.fn()
    const pages: string[] = []
    const d = await make({ left, channels: { call: (_m, _a, page) => void pages.push(page), send: (_m, _a, page) => void pages.push(page) } })
    const { id, cookie } = d.known()
    const a = await d.page(cookie)
    const b = await d.page(cookie, 'outra-aba-0123456789')
    await a.call('getState')
    b.say({ t: 'send', m: 'farWatch', a: ['x'] })
    await vi.waitFor(() => expect(pages).toHaveLength(2))
    expect(pages).toEqual([(await a.wait('ready')).seat, (await b.wait('ready')).seat])
    expect(pages[0]).not.toBe(pages[1])
    a.ws.terminate()
    await new Promise((r) => setTimeout(r, 30))
    // Só caiu: pode voltar.
    expect(left).not.toHaveBeenCalled()
    d.server.drop(id)
    expect(left.mock.calls.flat().sort()).toEqual([...pages].sort())
  })

  it('mensagem que não é nossa fecha a linha', async () => {
    const d = await make()
    const { cookie } = d.known()
    for (const bad of ['oi', '1 {"t":', 'x {"t":"hi"}']) {
      const p = await d.page(cookie)
      p.raw(bad)
      expect(await p.gone(), bad).toBe(LINE.rude)
    }
    const ws = d.socket({ Cookie: cookie })
    const code = new Promise((r) => ws.on('close', r))
    ws.on('open', () => ws.send('1 {"t":"call","id":1,"m":"getState","a":[]}'))
    expect(await code).toBe(LINE.rude)
    expect(d.calls).toEqual([])
  })

  it('mensagens demais em pouco tempo fecham a linha', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    for (let i = 0; i <= MOBILE_LIMITS.rate; i++) p.now({ t: 'hi' })
    expect(await p.gone()).toBe(LINE.rude)
  })

  it('64 pedidos esperando; o próximo ouve um não', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    let free = () => undefined as void
    const gate = new Promise<void>((r) => (free = r))
    d.handlers.getLog = () => gate
    for (let i = 1; i <= MOBILE_LIMITS.calls; i++) p.say({ t: 'call', id: 1_000 + i, m: 'getLog', a: [] })
    expect(await p.call('getState')).toMatchObject({ t: 'err', message: expect.stringContaining('Pedidos demais') })
    free()
    await p.wait('ok', MOBILE_LIMITS.calls)
    expect(await p.call('getState')).toMatchObject({ t: 'ok' })
  })
})

describe('o sinal cai', () => {
  it('volta de onde parou: nada se perde e nada roda duas vezes', async () => {
    const d = await make()
    const { cookie } = d.known()
    const a = await d.page(cookie)
    let free = (_: string) => undefined as void
    d.handlers.send = () => new Promise<string>((r) => (free = r))
    a.say({ t: 'call', id: 7, m: 'send', a: ['a1', 'faça'] })
    await vi.waitFor(() => expect(d.calls).toHaveLength(1))
    d.server.event({ type: 'power', onBattery: true })
    await a.wait('ev')
    const got = Math.max(...a.read.map((r) => r.n))
    a.ws.terminate()
    await vi.waitFor(() => expect(d.server.online(d.store.phones()[0].id)).toBe(false))
    // Fora do ar: o evento e a resposta esperam.
    d.server.event({ type: 'power', onBattery: false })
    free('feito')

    const b = await d.page(cookie, undefined, got)
    expect(b.of('ready')[0]).toMatchObject({ back: true, heard: 1 })
    // O celular não sabe se a mensagem chegou e manda de novo.
    b.say({ t: 'call', id: 7, m: 'send', a: ['a1', 'faça'] }, 1)
    expect(await b.wait('ok')).toMatchObject({ id: 7, v: 'feito' })
    expect(b.of('ev').map((m) => m.e)).toEqual([{ type: 'power', onBattery: false }])
    b.count(1)
    expect(await b.call('getState')).toMatchObject({ t: 'ok' })
    // Só olha agora: a repetida já foi lida, e não rodou.
    expect(d.calls.map((c) => c.method)).toEqual(['send', 'getState'])
  })

  it('a página que não chegou a ouvir o "pronto" não volta para aquela linha', async () => {
    const d = await make()
    const { cookie } = d.known()
    const a = await d.page(cookie)
    const old = (await a.wait('ready')).seat
    for (let i = 0; i < 3; i++) d.server.event({ type: 'power', onBattery: true })
    await a.wait('ev', 3)
    // O computador recomeçou a linha (outra página, ou longe demais), e a resposta se perdeu no caminho.
    const lost = await d.page(cookie, undefined, 3, 'linha-que-nao-existe-mais')
    expect((await lost.wait('ready')).back).toBe(false)
    lost.ws.terminate()
    // A página só conhece a linha antiga: voltar com aqueles números a deixaria surda.
    const b = await d.page(cookie, undefined, 3, old)
    expect(await b.wait('ready')).toMatchObject({ back: false, heard: 0 })
    d.server.event({ type: 'power', onBattery: false })
    await b.wait('ev')
    expect(b.read.find((r) => r.m.t === 'ev')!.n).toBe(1)
  })

  it('mensagem comprida atravessa em pedaços, nos dois sentidos, e quem recebe avisa que está lá', async () => {
    let now = 1_000
    const d = await make({ now: () => now })
    const { cookie } = d.known()
    const p = await d.page(cookie)
    const long = '🎂é'.repeat(60_000)
    d.handlers.send = (_id: string, text: string) => text
    expect(await p.call('send', 'a1', long)).toMatchObject({ t: 'ok', v: long })
    expect(d.calls[0].args[1]).toBe(long)
    // Parada no meio: cada pedaço mostra que a linha vive, no máximo uma vez por segundo.
    const parts = pieces(frame(2, encode({ t: 'call', id: 99, m: 'send', a: ['a1', long] })))
    const got = p.of('got').length
    now += 5_000
    p.raw(parts[0])
    await p.wait('got', got + 1)
    p.raw(parts[1])
    now += 1_000
    p.raw(parts[2])
    await p.wait('got', got + 2)
    expect(d.calls).toHaveLength(1)
    for (const part of parts.slice(3)) p.raw(part)
    await vi.waitFor(() => expect(d.calls).toHaveLength(2))
    expect(d.calls[1].args[1]).toBe(long)
  })

  it('pedaço antes de se apresentar fecha a linha', async () => {
    const d = await make()
    const ws = d.socket({ Cookie: d.known().cookie })
    ws.on('open', () => ws.send('+0 {"t":'))
    expect(await new Promise((r) => ws.on('close', r))).toBe(LINE.rude)
  })

  it('faltou uma mensagem no meio: a linha não segue como se nada fosse', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    p.say({ t: 'call', id: 1, m: 'getState', a: [] }, 3)
    expect(await p.gone()).toBe(LINE.rude)
    expect(d.calls).toEqual([])
  })

  it('longe por mais de dez minutos: começa de novo', async () => {
    let at = 1_000_000
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const d = await make({ now: () => at })
      const { cookie, id } = d.known()
      const a = await d.page(cookie)
      a.ws.terminate()
      await vi.waitFor(() => expect(d.server.online(id)).toBe(false))
      at += MOBILE_LIMITS.waiting.ms + 1
      vi.advanceTimersByTime(20_000)
      expect((await d.page(cookie)).of('ready')[0]).toMatchObject({ back: false, heard: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('quem para de ler não enche a memória do computador', async () => {
    const d = await make()
    const { cookie, id } = d.known()
    const p = await d.page(cookie)
    p.ws.pause()
    const big = 'x'.repeat(1024 * 1024)
    for (let i = 0; i < 40; i++) d.server.event({ type: 'notice', text: big } as never)
    expect(d.server.online(id)).toBe(false)
    p.ws.resume()
    await p.gone()
  })

  it('páginas demais: sai a que está longe, depois a mais velha, e ela sabe por quê', async () => {
    const d = await make()
    const { cookie } = d.known()
    const tab = (i: number) => `aba-${i}-0123456789abcdef`
    const pages = []
    for (let i = 0; i < MOBILE_LIMITS.tabs; i++) pages.push(await d.page(cookie, tab(i)))
    pages[3].ws.terminate()
    await vi.waitFor(() => expect(d.deps.changed).toHaveBeenCalledTimes(MOBILE_LIMITS.tabs + 1))
    await d.page(cookie, tab(20))
    expect(pages.map((p) => p.code)[0]).toBe(0)
    await d.page(cookie, tab(21))
    expect(await pages[0].gone()).toBe(LINE.crowded)
    expect(pages[1].code).toBe(0)
  })

  it('a mesma aba em outra linha fica com o lugar', async () => {
    const d = await make()
    const { cookie, id } = d.known()
    const a = await d.page(cookie)
    const b = await d.page(cookie)
    await a.gone()
    expect(d.server.online(id)).toBe(true)
    expect(await b.call('getState')).toMatchObject({ t: 'ok' })
  })

  it('a linha de um celular não vê o que é de outro', async () => {
    const d = await make()
    const [a, b] = [await d.page(d.known('A').cookie), await d.page(d.known('B').cookie)]
    d.handlers.getLog = () => 'só do A'
    await a.call('getLog', 'x')
    d.server.event({ type: 'power', onBattery: true })
    await b.wait('ev')
    expect(b.of('ok')).toEqual([])
  })
})

describe('perguntas e arquivos pela linha', () => {
  it('a pergunta do computador aparece no celular e a resposta volta', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    d.handlers.discardResult = () => messageBox(null, { message: 'Descartar?', buttons: ['Descartar', 'Cancelar'] }).then((r) => r.response)
    const r = p.call('discardResult', 'r1')
    const { id, ask } = await p.wait('ask')
    expect(ask).toMatchObject({ kind: 'box', message: 'Descartar?' })
    p.say({ t: 'answer', id, v: { response: 0 } })
    expect(await r).toMatchObject({ t: 'ok', v: 0 })
  })

  it('anda pelas pastas só enquanto um seletor está aberto', async () => {
    const d = await make()
    const p = await d.page(d.known().cookie)
    p.say({ t: 'walk', id: 'inventado', path: '/' })
    d.handlers.pickFolder = () => openPaths(null, { properties: ['openDirectory'] }).then((x) => x[0] ?? null)
    const r = p.call('pickFolder')
    const { id } = await p.wait('ask')
    const to = mkdtempSync(join(tmpdir(), 'pasta-'))
    p.say({ t: 'walk', id, path: to })
    expect((await p.wait('folder')).at.path).toBe(to)
    p.say({ t: 'walk', id, path: '\\\\servidor\\x' })
    expect((await p.wait('folder', 2)).error).toMatch(/não é deste computador/)
    p.say({ t: 'answer', id, v: to })
    expect(await r).toMatchObject({ v: to })
    expect(p.of('folder')).toHaveLength(2)
  })

  it('o arquivo do celular chega inteiro, e só para o seletor aberto', async () => {
    const d = await make()
    const { cookie } = d.known()
    const other = d.known('outro')
    const p = await d.page(cookie)
    d.handlers.pickCustomersCsv = async () => {
      const [f] = await openPaths(null, { filters: [{ name: 'CSV', extensions: ['csv'] }] })
      return f ? readFileSync(f, 'utf8') : null
    }
    const r = p.call('pickCustomersCsv')
    const { id } = await p.wait('ask')
    const up = (name: string, headers: Record<string, string | undefined> = {}, ask = id) => d.http(`/upload?ask=${ask}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { Cookie: cookie, ...headers }, body: 'nome\nAna' })
    expect((await up('a.csv', { Cookie: undefined })).status).toBe(401)
    expect((await up('a.csv', { Cookie: other.cookie })).status).toBe(409)
    expect((await up('a.csv', { Origin: 'https://evil.com' })).status).toBe(403)
    expect((await up('a.exe')).status).toBe(409)
    expect((await up('a.csv', {}, 'outro')).status).toBe(409)
    expect((await up('clientes.csv')).status).toBe(200)
    p.say({ t: 'answer', id, v: true })
    expect(await r).toMatchObject({ v: 'nome\nAna' })
  })

  it('o que o computador exporta desce uma vez, só para quem pediu', async () => {
    const d = await make()
    const { cookie } = d.known()
    const p = await d.page(cookie)
    let where = ''
    d.handlers.saveMarkdown = async () => {
      where = (await savePath(null, { defaultPath: 'Conversa é.md' }))!
      writeFileSync(where, '# oi')
      return where
    }
    expect(await p.call('saveMarkdown', 'x', 'y')).toMatchObject({ v: 'Conversa é.md' })
    const { token } = await p.wait('get')
    expect((await d.http(`/get/${token}`, { headers: { Cookie: d.known('outro').cookie } })).status).toBe(404)
    const file = await d.http(`/get/${token}`, { headers: { Cookie: cookie } })
    expect([file.status, file.text, file.headers['content-disposition']]).toEqual([200, '# oi', "attachment; filename*=UTF-8''Conversa%20%C3%A9.md"])
    expect((await d.http(`/get/${token}`, { headers: { Cookie: cookie } })).status).toBe(404)
    await vi.waitFor(() => expect(existsSync(where)).toBe(false))
  })

  it('a mídia do estúdio toca por partes, e só mídia sai', async () => {
    const d = await make()
    const { cookie } = d.known()
    const folder = mkdtempSync(join(tmpdir(), 'midia-'))
    writeFileSync(join(folder, 'v.mp4'), '0123456789')
    writeFileSync(join(folder, 'chave.txt'), 'segredo')
    const get = (path: string, Range?: string) => d.http(`/media/${encodeURIComponent(path)}`, { headers: { Cookie: cookie, Range } })
    expect(await get(join(folder, 'v.mp4'))).toMatchObject({ status: 200, text: '0123456789' })
    const part = await get(join(folder, 'v.mp4'), 'bytes=2-4')
    expect([part.status, part.text, part.headers['content-range'], part.headers['content-type']]).toEqual([206, '234', 'bytes 2-4/10', 'video/mp4'])
    expect((await get(join(folder, 'v.mp4'), 'bytes=-3')).text).toBe('789')
    expect((await get(join(folder, 'v.mp4'), 'bytes=7-')).text).toBe('789')
    expect((await get(join(folder, 'v.mp4'), 'bytes=50-')).status).toBe(416)
    expect((await get(join(folder, 'chave.txt'))).status).toBe(404)
    expect((await get(folder)).status).toBe(404)
    expect((await d.http(`/media/${encodeURIComponent(join(folder, 'v.mp4'))}`)).status).toBe(401)
  })
})

it('o endereço dos testes é o que o servidor espera', () => expect(new URL(ORIGIN).protocol).toBe('https:'))
