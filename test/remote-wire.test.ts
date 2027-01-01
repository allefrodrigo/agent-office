import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { generateKeyPairSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSummary, OfficeEvent, RemotePatch } from '@shared/types'
import { DATA_FILES } from '../src/main/backups'
import { RemoteClient, pairWith } from '../src/main/remote/client'
import { OFFER_MS, OFFER_TRIES, proxyHeader, RemoteHost, type HostDeps } from '../src/main/remote/host'
import { RemoteDesk } from '../src/main/remote'
import { REMOTE_FILE, RemoteStore, type PeerRecord } from '../src/main/remote/store'
import { Tailscale } from '../src/main/remote/tailscale'
import { codeKey, codeProof, greet, prove, rawPublic, Wire, type Identity } from '../src/main/remote/wire'
import { REMOTE_LIMITS, viewOffice } from '@shared/remote'
import { agent, source } from './remote.test'

// Escritórios pareados: the line, the code and the doorman, over real sockets on 127.0.0.1.

const sealer = { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from([...Buffer.from(t)].map((b) => b ^ 0x5a)), decryptString: (d: Buffer) => Buffer.from([...d].map((b) => b ^ 0x5a)).toString() }
const dirs: string[] = []
/** A folder of this run: the test keys go away with it. */
const newDir = () => {
  dirs.push(mkdtempSync(join(tmpdir(), 'ao-remoto-')))
  return dirs.at(-1)!
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const newStore = (name: string, s: ConstructorParameters<typeof RemoteStore>[1] = sealer) => {
  const store = new RemoteStore(newDir(), s, 'darwin')
  store.name = name
  return store
}

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const c of cleanup.splice(0).reverse()) c()
})

// The code is slow to check on purpose (scrypt): a busy machine needs time.
vi.setConfig({ testTimeout: 30_000 })
async function until(ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('não aconteceu a tempo')
    await new Promise((r) => setTimeout(r, 5))
  }
}

async function hostWith(store: RemoteStore, over: Partial<HostDeps> = {}) {
  const office = { now: source() }
  const host = new RemoteHost({ store, view: (p) => viewOffice(office.now, p.floors), platform: 'win32', changed: () => undefined, ...over })
  const port = await host.start()
  cleanup.push(() => host.stop())
  return { host, port, office }
}

/** The two computers paired through the real exchange. */
async function paired(over: Partial<HostDeps> = {}, floors = ['loja']) {
  const pc = newStore('PC')
  const mac = newStore('Mac')
  const h = await hostWith(pc, over)
  const { code } = h.host.offer()
  const job = pairWith({ store: mac, platform: 'darwin' }, { address: '127.0.0.1', port: h.port }, code, { floors: [], port: 47610 })
  await until(() => !!h.host.offering()?.guest)
  h.host.answer({ floors, watch: true })
  const id = await job
  await until(() => pc.peers().length === 1)
  return { pc, mac, id, ...h }
}

function look(mac: RemoteStore, id: string, awake?: (address: string) => Promise<boolean>) {
  const patches: (RemotePatch | null)[] = []
  const client = new RemoteClient(id, { store: mac, platform: 'darwin', awake, patch: (_p, patch) => patches.push(patch) > 0, changed: () => undefined })
  cleanup.push(() => client.stop())
  client.start()
  return { client, patches }
}

const call = (port: number): Promise<Socket> =>
  new Promise((resolve) => {
    const s = connect(port, '127.0.0.1', () => resolve(s))
    s.on('error', () => undefined)
    cleanup.push(() => s.destroy())
  })
/** Resolves with every byte the other side sent before hanging up. */
const hungUp = (s: Socket): Promise<Buffer> =>
  new Promise((resolve) => {
    const got: Buffer[] = []
    s.on('data', (d) => got.push(d))
    s.on('close', () => resolve(Buffer.concat(got)))
  })
const stranger = (): Identity => {
  const k = generateKeyPairSync('ed25519')
  return { privateKey: k.privateKey, publicKey: rawPublic(k.publicKey).toString('base64') }
}

describe('parear', () => {
  it('código certo e um sim: os dois guardam um ao outro', async () => {
    const { pc, mac, id } = await paired()
    expect(mac.peer(id)).toMatchObject({ name: 'PC', platform: 'win32', level: 'off', watch: true })
    expect(pc.peers()[0]).toMatchObject({ name: 'Mac', platform: 'darwin', level: 'view', floors: ['loja'], watch: false })
    expect(mac.peer(id)!.key).toBe(pc.me().publicKey)
    expect(pc.peers()[0].key).toBe(mac.me().publicKey)
  })

  it('sem o sim, ninguém guarda nada', async () => {
    const pc = newStore('PC')
    const mac = newStore('Mac')
    const { host, port } = await hostWith(pc)
    const { code } = host.offer()
    const job = pairWith({ store: mac, platform: 'darwin' }, { address: '127.0.0.1', port }, code, { floors: [], port: 47610 })
    const refused = expect(job).rejects.toThrow('não aceitou o pareamento')
    await until(() => !!host.offering()?.guest)
    host.cancelOffer()
    await refused
    expect([pc.peers(), mac.peers()]).toEqual([[], []])
  })

  it('cinco erros queimam o código, e o certo já não vale', async () => {
    const pc = newStore('PC')
    const mac = newStore('Mac')
    const { host, port } = await hostWith(pc)
    const { code } = host.offer()
    const wrong = code.startsWith('A') ? `B${code.slice(1)}` : `A${code.slice(1)}`
    const go = (c: string) => pairWith({ store: mac, platform: 'darwin' }, { address: '127.0.0.1', port }, c, { floors: [], port: 47610 })
    for (let i = 0; i < OFFER_TRIES; i++) await expect(go(wrong)).rejects.toThrow('Código errado')
    expect(host.offering()).toBeNull()
    await expect(go(code)).rejects.toThrow()
    expect(pc.peers()).toEqual([])
  })

  it('dez palpites ao mesmo tempo não passam do limite', async () => {
    const pc = newStore('PC')
    const mac = newStore('Mac')
    let checked = 0
    const { host, port } = await hostWith(pc)
    host.offer()
    const all = await Promise.allSettled(Array.from({ length: 10 }, () => pairWith({ store: mac, platform: 'darwin' }, { address: '127.0.0.1', port }, 'AAAAAAAAAAAA', { floors: [], port: 47610 })))
    for (const r of all) if (r.status === 'rejected' && /Código errado/.test(r.reason.message)) checked++
    expect(checked).toBeLessThanOrEqual(10)
    expect(host.offering()).toBeNull()
    expect(pc.peers()).toEqual([])
  })

  it('código vencido não entra', async () => {
    let now = Date.now()
    const pc = newStore('PC')
    const { host, port } = await hostWith(pc, { now: () => now })
    const { code } = host.offer()
    now += OFFER_MS + 1
    await expect(pairWith({ store: newStore('Mac'), platform: 'darwin' }, { address: '127.0.0.1', port }, code, { floors: [], port: 47610 })).rejects.toThrow()
    expect(host.offering()?.guest).toBeUndefined()
  })

  it('sem código na tela, a porta não pareia', async () => {
    const { port } = await hostWith(newStore('PC'))
    await expect(pairWith({ store: newStore('Mac'), platform: 'darwin' }, { address: '127.0.0.1', port }, 'AAAAAAAAAAAA', { floors: [], port: 47610 })).rejects.toThrow()
  })

  it('o código vale uma vez', async () => {
    const pc = newStore('PC')
    const { host, port } = await hostWith(pc)
    const { code } = host.offer()
    const first = pairWith({ store: newStore('Mac'), platform: 'darwin' }, { address: '127.0.0.1', port }, code, { floors: [], port: 47610 })
    await until(() => !!host.offering()?.guest)
    host.answer({ floors: [], watch: false })
    await first
    await expect(pairWith({ store: newStore('Outro'), platform: 'linux' }, { address: '127.0.0.1', port }, code, { floors: [], port: 47610 })).rejects.toThrow()
    expect(pc.peers()).toHaveLength(1)
  })

  it('quem responde sem saber o código não engana o convidado', async () => {
    const fake = stranger()
    const server: Server = createServer((s) => {
      const w = new Wire(s)
      void (async () => {
        const session = await greet(w, 'host')
        await w.nextMessage(4_000)
        const key = await codeKey(session, 'BBBBBBBBBBBB')
        w.send({ t: 'yes', ...prove(session, 'host', fake), code: codeProof(session, 'host', fake.publicKey, key), name: 'PC', platform: 'win32' })
      })().catch(() => undefined)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    cleanup.push(() => server.close())
    const mac = newStore('Mac')
    await expect(pairWith({ store: mac, platform: 'darwin' }, { address: '127.0.0.1', port: (server.address() as { port: number }).port }, 'AAAAAAAAAAAA', { floors: [], port: 47610 })).rejects.toThrow()
    expect(mac.peers()).toEqual([])
  })
})

describe('ver o outro escritório', () => {
  it('chega o escritório liberado e depois só o que muda', async () => {
    const { mac, id, host, office } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    expect(client.link).toBe('online')
    expect(patches[0]).toMatchObject({ full: true, floors: [{ id: `peer:${id}:loja` }] })
    expect(patches[0]!.agents!.map((a) => a.id)).toEqual([`peer:${id}:a2`])
    office.now = source({ agents: [agent({ id: 'a2', name: 'Grace', project: 'loja', status: 'waiting' })] })
    host.poke()
    await until(() => patches.length === 2)
    expect(Object.keys(patches[1]!)).toEqual(['agents'])
    host.poke()
    await new Promise((r) => setTimeout(r, 200))
    expect(patches).toHaveLength(2)
  })

  it('esconder um andar tira os agentes dele do outro lado', async () => {
    const { pc, mac, id, host } = await paired({}, ['loja', 'cofre'])
    const { patches } = look(mac, id)
    await until(() => patches.length === 1)
    pc.update(pc.peers()[0].id, { floors: ['loja'] })
    host.poke()
    await until(() => patches.length === 2)
    expect(patches[1]!.gone).toEqual([`peer:${id}:a3`])
    expect(patches[1]!.floors!.map((f) => f.name)).toEqual(['LOJA'])
  })

  it('desfazer o pareamento derruba a conexão aberta e não deixa voltar', async () => {
    const { pc, mac, id, host } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => client.link === 'online' && patches.length === 1)
    const guest = pc.peers()[0].id
    pc.remove(guest)
    host.drop(guest)
    await until(() => client.link !== 'online')
    client.now()
    await until(() => client.link === 'denied')
    // O que estava na tela sai junto.
    expect(patches.at(-1)).toBeNull()
  })

  it('desfazer e fechar a porta em seguida: o outro lado sabe que acabou, e os andares saem na hora', async () => {
    const { pc, mac, id, host } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    const guest = pc.peers()[0].id
    pc.remove(guest)
    host.drop(guest)
    host.stop()
    await until(() => client.link !== 'online')
    expect([client.link, patches.at(-1)]).toEqual(['denied', null])
    // A porta fechada não vira "app fechado".
    client.now()
    await new Promise((r) => setTimeout(r, 200))
    expect(client.link).toBe('denied')
  })

  it('nível desligado recusa, e ligar de novo libera', async () => {
    const { pc, mac, id } = await paired()
    pc.update(pc.peers()[0].id, { level: 'off' })
    const { client, patches } = look(mac, id)
    await until(() => client.link === 'denied')
    expect(patches).toEqual([])
    pc.update(pc.peers()[0].id, { level: 'view' })
    client.now()
    await until(() => client.link === 'online')
  })

  it('a rede cai e volta: a tela fica igual à do anfitrião', async () => {
    const { mac, id, host, port, office } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    host.stop()
    await until(() => client.link !== 'online')
    office.now = source({ agents: [agent({ id: 'a9', name: 'Radia', project: 'loja' })] })
    await until(() => !host.listening)
    await host.start(port)
    client.now()
    await until(() => client.link === 'online' && patches.length === 2)
    expect(patches[1]).toMatchObject({ full: true })
    expect(patches[1]!.agents!.map((a) => a.name)).toEqual(['Radia'])
  })

  it('quem se despede deixou o app fechado, não o computador desligado', async () => {
    const { mac, id, host } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    host.stop()
    await until(() => client.link !== 'online')
    expect(client.link).toBe('closed')
  })

  // O Windows ignora a chamada a uma porta fechada, em vez de recusar: só o Tailscale sabe que ele está ligado.
  it('sem resposta, pergunta ao Tailscale se o computador está ligado', async () => {
    const mac = newStore('Mac')
    // Um endereço que não existe nesta máquina: a chamada falha sem ser recusada.
    const id = mac.add({ key: newStore('PC').me().publicKey, name: 'PC', platform: 'win32', address: 'nao-existe.invalid', port: 47610, pairedAt: 1, level: 'off', floors: [], watch: true })
    const asked: string[] = []
    const on = look(mac, id, async (a) => asked.push(a) > 0)
    await until(() => on.client.link === 'closed')
    const off = look(mac, id, async () => false)
    await until(() => off.client.link === 'offline')
    expect(asked).toEqual(['nao-existe.invalid'])
    const pair = (awake: boolean) => pairWith({ store: mac, platform: 'darwin', awake: async () => awake }, { address: 'nao-existe.invalid', port: 47610 }, 'AAAAAAAAAAAA', { floors: [], port: 47610 })
    await expect(pair(true)).rejects.toThrow('Aceitar um computador')
    await expect(pair(false)).rejects.toThrow('não respondeu')
  })

  it('outra chave no mesmo endereço não vira o computador pareado', async () => {
    const { mac, id } = await paired()
    const impostor = newStore('PC')
    const { port } = await hostWith(impostor)
    impostor.add({ ...mac.peer(id)!, key: mac.me().publicKey, level: 'view', floors: ['loja'] } as PeerRecord)
    mac.update(id, { port })
    const { client, patches } = look(mac, id)
    await until(() => client.link === 'denied')
    expect(patches).toEqual([])
  })

  it('mensagem fora do contrato fecha a conexão sem chegar à tela', async () => {
    const { pc, mac, id, host } = await paired({ view: () => ({ floors: [{ id: 'loja', name: 'x', logo: 'javascript:alert(1)' }], squads: [], agents: [], requests: [], results: [], level: 'view', closed: [] }) })
    const { client, patches } = look(mac, id)
    await until(() => client.link === 'offline')
    expect(patches).toEqual([])
    expect(pc.peers()).toHaveLength(1)
    host.stop()
  })
})

describe('limites de quem já está pareado', () => {
  it('pausar tira quem está vendo na hora, mesmo com um código na tela', async () => {
    const { pc, mac, id, host, office } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    host.offer()
    pc.paused = true
    host.dismiss()
    office.now = source({ agents: [agent({ id: 'novo', project: 'loja' })] })
    host.poke()
    await until(() => client.link !== 'online')
    client.now()
    await until(() => client.link === 'denied')
    expect(host.listening).toBe(true)
    expect(JSON.stringify(patches)).not.toContain('novo')
  })

  it('com a pausa ligada, uma novidade não sai nem para quem ainda não caiu', async () => {
    const { pc, mac, id, host, office } = await paired()
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    office.now = source({ agents: [agent({ id: 'novo', project: 'loja' })] })
    host.poke()
    pc.paused = true
    await until(() => client.link !== 'online')
    expect(patches.filter(Boolean)).toHaveLength(1)
  })

  it('um quadro grande em milhares de pedaços chega em tempo linear', () => {
    const w = new Wire(Object.assign(new (class { on() {} setNoDelay() {} destroy() {} })()) as unknown as Socket)
    w.limit = 16 * 1024 * 1024
    const size = 12 * 1024 * 1024
    const whole = Buffer.concat([Buffer.alloc(4), Buffer.alloc(size, 7), Buffer.from([0, 0, 0, 2, 9, 9, 0])])
    whole.writeUInt32BE(size)
    const joined = { bytes: 0 }
    const concat = Buffer.concat
    Buffer.concat = ((list: Buffer[]) => {
      const out = concat(list)
      joined.bytes += out.length
      return out
    }) as typeof Buffer.concat
    try {
      for (let i = 0; i < whole.length; i += 1_024) w.feed(whole.subarray(i, i + 1_024))
    } finally {
      Buffer.concat = concat
    }
    expect(joined.bytes).toBeLessThan(size * 1.01)
    return Promise.all([w.next(10), w.next(10)]).then(([a, b]) => {
      expect([a.length, a[size - 1], [...b]]).toEqual([size, 7, [9, 9]])
    })
  })

  it('convidado que não lê para de receber, e o anfitrião não acumula', async () => {
    const { pc, mac, port, host, office } = await paired()
    const big = 'x'.repeat(REMOTE_LIMITS.result)
    const flood = (n: number) => source({ results: Array.from({ length: 100 }, (_, i) => ({ id: `${n}-${i}`, agentId: 'a2', text: big, isError: false, costUsd: 0, durationMs: 0, turns: 0, createdAt: 1 })) })
    const s = await call(port)
    const w = new Wire(s)
    const session = await greet(w, 'guest', 'open')
    w.send({ ...prove(session, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
    expect(await w.nextMessage(3_000)).toMatchObject({ ok: true })
    s.pause()
    w.send({ t: 'ready' })
    const line = () => [...(host as unknown as { guests: Set<{ wire: Wire }> }).guests][0].wire
    await until(() => host.watching(pc.peers()[0].id))
    let most = 0
    for (let n = 0; n < 60; n++) {
      office.now = flood(n)
      ;(host as unknown as { flush(): void }).flush()
      most = Math.max(most, line().backlog)
      if (n % 10 === 0) await new Promise((r) => setTimeout(r, 5))
    }
    // Cada novidade tem 400 KB: sem o limite seriam 24 MB.
    expect(most).toBeGreaterThan(1024 * 1024)
    expect(most).toBeLessThan(2 * 1024 * 1024)
  })

  it('convidado que só pede e não lê as respostas é desligado', async () => {
    const { pc, mac, port, host, id } = await paired({ run: async () => ({ text: 'x'.repeat(200_000), isError: false }) })
    void id
    pc.update(pc.peers()[0].id, { level: 'talk' })
    const s = await call(port)
    const w = new Wire(s)
    const session = await greet(w, 'guest', 'open')
    w.send({ ...prove(session, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
    expect(await w.nextMessage(3_000)).toMatchObject({ ok: true })
    s.pause()
    w.send({ t: 'ready' })
    const guests = (host as unknown as { guests: Set<{ wire: Wire }> }).guests
    await until(() => host.watching(pc.peers()[0].id))
    const line = [...guests][0].wire
    let most = 0
    for (let n = 0; n < 140 && !line.closed; n++) {
      w.send({ t: 'call', id: `p${n}`.padEnd(12, 'x'), call: { method: 'result', args: { resultId: 'x2' } } })
      await new Promise((r) => setTimeout(r, 2))
      most = Math.max(most, line.backlog)
    }
    await until(() => line.closed)
    expect(most).toBeLessThan(12 * 1024 * 1024)
  })

  it('anfitrião que manda mensagens demais é desligado e espera para voltar', async () => {
    let n = 0
    const { mac, id, host } = await paired({ view: () => ({ floors: [{ id: 'loja', name: `n${n++}` }], squads: [], agents: [], requests: [], results: [], level: 'view', closed: [] }) })
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    for (let i = 0; i < 2_000; i++) (host as unknown as { flush(): void }).flush()
    await until(() => client.link === 'offline')
    expect(patches.length).toBeLessThan(1_700)
    await new Promise((r) => setTimeout(r, 1_300))
    expect(client.link).toBe('offline')
  })
})

describe('quem insiste', () => {
  /** A paired host that proves who it is and then sends whatever `say` wants. */
  const rogue = async (say: (w: Wire) => void) => {
    const { pc, mac, id, host } = await paired()
    host.stop()
    const calls: number[] = []
    const server = createServer((s) => {
      calls.push(Date.now())
      const w = new Wire(s)
      void (async () => {
        const session = await greet(w, 'host')
        await w.nextMessage(3_000)
        w.limit = 1024 * 1024
        w.send({ ...prove(session, 'host', pc.me()), name: 'PC', platform: 'win32', ok: true })
        await w.nextMessage(3_000)
        say(w)
      })().catch(() => undefined)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    cleanup.push(() => server.close())
    mac.update(id, { port: (server.address() as { port: number }).port })
    return { ...look(mac, id), calls }
  }
  /** Seals bytes that are not JSON, as a host that broke on purpose would. */
  const garbage = (w: Wire, size: number) => {
    const real = JSON.stringify
    JSON.stringify = () => '['.repeat(size)
    try {
      w.send(null)
    } finally {
      JSON.stringify = real
    }
  }

  it('mensagem cifrada certa com lixo dentro: cai e espera um minuto, sem religar em seguida', async () => {
    const { client, calls } = await rogue((w) => garbage(w, 100_000))
    await until(() => client.link === 'offline')
    await new Promise((r) => setTimeout(r, 2_500))
    expect(calls).toHaveLength(1)
  })

  it('conexão que cai logo depois de entrar espera cada vez mais', async () => {
    const { calls } = await rogue((w) => w.close())
    await until(() => calls.length === 3, 6_000)
    expect(calls[2] - calls[1]).toBeGreaterThan(1_700)
  })
})

describe('quem não foi convidado', () => {
  it('chave desconhecida cai sem ouvir nada além da chave descartável', async () => {
    const { port } = await paired()
    const s = await call(port)
    const w = new Wire(s)
    const session = await greet(w, 'guest', 'open')
    w.send({ ...prove(session, 'guest', stranger()), name: 'Intruso', platform: 'linux' })
    await expect(w.nextMessage(3_000)).rejects.toThrow('closed')
  })

  it('assinatura de outra conexão não serve nesta', async () => {
    const { mac, port } = await paired()
    const old = await greet(new Wire(await call(port)), 'guest', 'open')
    const w = new Wire(await call(port))
    await greet(w, 'guest', 'open')
    w.send({ ...prove(old, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
    await expect(w.nextMessage(3_000)).rejects.toThrow('closed')
  })

  it('assinatura feita para parear não abre a conexão', async () => {
    const { mac, port } = await paired()
    const w = new Wire(await call(port))
    const session = await greet(w, 'guest', 'open')
    w.send({ ...prove({ ...session, mode: 'pair' }, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
    await expect(w.nextMessage(3_000)).rejects.toThrow('closed')
  })

  it('página de navegador, lixo e quadro grande caem na hora', async () => {
    const { port } = await paired()
    for (const bytes of [Buffer.from('GET / HTTP/1.1\r\nHost: x\r\nOrigin: https://exemplo.com\r\n\r\n'), Buffer.alloc(64, 0xff), Buffer.from([0, 0, 0x20, 0, 1])]) {
      const s = await call(port)
      const end = hungUp(s)
      s.write(bytes)
      expect((await end).length).toBe(0)
    }
  })

  it('quem conecta e fica calado cai em segundos, e poucos cabem ao mesmo tempo', async () => {
    const { port, host } = await paired()
    // A conexão que pareou ainda ocupa um lugar até fechar, e no Windows ela demora mais.
    await until(() => host['strangers'].size === 0)
    const gone: number[] = []
    const ends: Promise<Buffer>[] = []
    await Promise.all(Array.from({ length: 8 }, async (_, i) => void ends.push(hungUp(await call(port)).then((b) => (gone.push(i), b)))))
    await new Promise((r) => setTimeout(r, 50))
    expect(gone).toEqual([])
    // O nono entra no lugar do mais antigo, em vez de ficar de fora. Qual é, só o sistema sabe: as oito chegaram juntas.
    const last = await call(port)
    const lastEnd = hungUp(last)
    expect((await Promise.race(ends)).length).toBe(0)
    await new Promise((r) => setTimeout(r, 50))
    expect([gone.length, last.destroyed]).toEqual([1, false])
    await Promise.all([...ends, lastEnd])
  })

  it('oito calados não impedem o computador pareado de entrar', async () => {
    const { mac, id, port } = await paired()
    await Promise.all(Array.from({ length: 8 }, () => call(port)))
    await new Promise((r) => setTimeout(r, 50))
    const { client } = look(mac, id)
    await until(() => client.link === 'online', 1_500)
  })

  it('convidado que manda um pedido fora do contrato cai', async () => {
    const { mac, port } = await paired()
    const w = new Wire(await call(port))
    const session = await greet(w, 'guest', 'open')
    w.send({ ...prove(session, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
    expect(await w.nextMessage(3_000)).toMatchObject({ ok: true })
    w.send({ t: 'call', method: 'send', args: ['a2', '!rm -rf ~'] })
    await expect(w.nextMessage(3_000)).rejects.toThrow('closed')
  })

  it('um quadro trocado no caminho não abre', async () => {
    const { mac, id, port, office, host } = await paired()
    // Um programa no meio, que copia tudo e muda um byte de uma mensagem do anfitrião.
    let frames = 0
    const middle = createServer((guest) => {
      const s = connect(port, '127.0.0.1')
      guest.on('error', () => undefined)
      s.on('error', () => undefined)
      guest.pipe(s)
      s.on('data', (d) => {
        if (++frames === 4) d[d.length - 1] ^= 1
        guest.write(d)
      })
      s.on('close', () => guest.destroy())
    })
    await new Promise<void>((r) => middle.listen(0, '127.0.0.1', r))
    cleanup.push(() => middle.close())
    mac.update(id, { port: (middle.address() as { port: number }).port })
    const { client, patches } = look(mac, id)
    await until(() => patches.length === 1)
    office.now = source({ agents: [] })
    host.poke()
    await until(() => client.link === 'offline')
    expect(patches).toHaveLength(1)
  })
})

describe('o Tailscale na frente', () => {
  const proxy = (ip: string) => {
    const b = Buffer.alloc(28)
    Buffer.from('0d0a0d0a000d0a515549540a', 'hex').copy(b)
    b[12] = 0x21
    b[13] = 0x11
    b.writeUInt16BE(12, 14)
    Buffer.from(ip.split('.').map(Number)).copy(b, 16)
    return b
  }

  it('lê o cabeçalho PROXY v2, inteiro ou em pedaços', () => {
    const b = proxy('100.64.1.2')
    expect(proxyHeader(b)).toEqual({ ip: '100.64.1.2', size: 28 })
    expect(proxyHeader(b.subarray(0, 5))).toBeUndefined()
    expect(proxyHeader(b.subarray(0, 20))).toBeUndefined()
    expect(proxyHeader(Buffer.from('GET / HTTP/1.1'))).toBeNull()
  })

  it('sem o cabeçalho, ou de outra conta, a chave certa não basta', async () => {
    const { mac, port, asked } = await (async () => {
      const asked: string[] = []
      const pc = newStore('PC')
      const mac = newStore('Mac')
      pc.add({ key: mac.me().publicKey, name: 'Mac', platform: 'darwin', address: '100.64.1.2', port: 1, pairedAt: 1, level: 'view', floors: ['loja'], watch: false })
      const h = await hostWith(pc, { caller: async (ip) => (asked.push(ip), ip === '100.64.1.2' ? { name: 'mac', userId: 1, tagged: false } : null) })
      return { mac, asked, ...h }
    })()
    const enter = async (head: Buffer | null) => {
      const s = await call(port)
      if (head) s.write(head)
      const w = new Wire(s)
      const session = await greet(w, 'guest', 'open')
      w.send({ ...prove(session, 'guest', mac.me()), name: 'Mac', platform: 'darwin' })
      return w.nextMessage(3_000)
    }
    await expect(enter(null)).rejects.toThrow('closed')
    await expect(enter(proxy('100.64.9.9'))).rejects.toThrow('closed')
    expect(await enter(proxy('100.64.1.2'))).toMatchObject({ ok: true })
    expect(asked).toEqual(['100.64.9.9', '100.64.1.2'])
  })

  it('um endereço só não ocupa mais de dois lugares', async () => {
    const { port } = await hostWith(newStore('PC'), { caller: async () => null })
    const from = async (ip: string) => {
      const s = await call(port)
      s.write(proxy(ip))
      return s
    }
    const other = await from('100.64.1.2')
    const same = [await from('100.64.9.9'), await from('100.64.9.9'), await from('100.64.9.9')]
    expect((await hungUp(same[0])).length).toBe(0)
    await new Promise((r) => setTimeout(r, 50))
    expect([other, same[1], same[2]].map((s) => s.destroyed)).toEqual([false, false, false])
  })

  it('quem não diz de onde vem não empurra quem já disse', async () => {
    const { port } = await hostWith(newStore('PC'), { caller: async () => null })
    const honest = await call(port)
    honest.write(proxy('100.64.1.2'))
    await new Promise((r) => setTimeout(r, 50))
    for (let i = 0; i < 60; i++) await call(port)
    await new Promise((r) => setTimeout(r, 50))
    expect(honest.destroyed).toBe(false)
  })

  it('o Tailscale que falha uma vez, ou a lista cheia, não tranca o computador certo', async () => {
    let fails = 1
    const { host } = await hostWith(newStore('PC'), { caller: async (ip) => (ip === '100.64.1.2' ? (fails-- > 0 ? undefined : { name: 'mac', userId: 1, tagged: false }) : null) })
    host.offer()
    const inner = host as unknown as { open: unknown; typist(o: unknown, ip: string): Promise<unknown> }
    const ask = (ip: string) => inner.typist(inner.open, ip)
    expect(await ask('100.64.1.2')).toBeUndefined()
    expect(await ask('100.64.1.2')).toMatchObject({ name: 'mac' })
    // Código novo, lista vazia: agora os outros chegam antes.
    host.offer()
    for (let i = 0; i < 40; i++) expect(await ask(`100.64.9.${i}`)).toBeNull()
    expect(await ask('100.64.1.2')).toMatchObject({ name: 'mac' })
  })

  it('palpite de quem não é da conta não gasta tentativa nem roda o Tailscale de novo', async () => {
    const asked: string[] = []
    const { host, port } = await hostWith(newStore('PC'), { caller: async (ip) => (asked.push(ip), ip === '100.64.1.2' ? { name: 'mac', userId: 1, tagged: false } : null) })
    const { code } = host.offer()
    // Um computador atrás do Tailscale: o cabeçalho entra antes do primeiro byte dele.
    const behind = async (ip: string) => {
      const front = createServer((s) => {
        const to = connect(port, '127.0.0.1', () => (to.write(proxy(ip)), s.pipe(to).pipe(s)))
        to.on('error', () => s.destroy())
        s.on('error', () => to.destroy())
      })
      await new Promise<void>((r) => front.listen(0, '127.0.0.1', r))
      cleanup.push(() => front.close())
      return (front.address() as { port: number }).port
    }
    const [intruder, mine] = [await behind('100.64.9.9'), await behind('100.64.1.2')]
    const go = (p: number, c: string) => pairWith({ store: newStore('Mac'), platform: 'darwin' }, { address: '127.0.0.1', port: p }, c, { floors: [], port: 47610 })
    for (let i = 0; i < OFFER_TRIES + 2; i++) await expect(go(intruder, 'AAAAAAAAAAAA')).rejects.toThrow()
    expect(asked).toEqual(['100.64.9.9'])
    const job = go(mine, code)
    await until(() => !!host.offering()?.guest)
    expect(host.offering()!.guest).toEqual({ name: 'Mac', platform: 'darwin', device: 'mac', share: false })
    host.answer({ floors: [], watch: false })
    await job
  })

  const cli = (over: Record<string, () => { code?: number; out?: string; err?: string }> = {}) => {
    const calls: string[] = []
    let tcp: Record<string, { TCPForward: string }> = {}
    const ts = new Tailscale('darwin', async (args) => {
      const line = args.join(' ')
      calls.push(line)
      for (const [k, f] of Object.entries(over)) if (line.startsWith(k)) return { code: 0, out: '', err: '', ...f() }
      if (line === 'serve status --json') return { code: 0, out: JSON.stringify(Object.keys(tcp).length ? { TCP: tcp } : {}), err: '' }
      if (line.endsWith('off')) tcp = {}
      else if (line.startsWith('serve')) tcp = { 47610: { TCPForward: args.at(-1)!.replace('tcp://', '') } }
      if (line.startsWith('status')) return { code: 0, out: JSON.stringify({ BackendState: 'Running', Self: { UserID: 7, HostName: 'eu' }, Peer: { a: { UserID: 7, OS: 'windows', DNSName: 'pc.rede.ts.net.', TailscaleIPs: ['100.64.1.2'], Online: true }, b: { UserID: 8, OS: 'windows', TailscaleIPs: ['100.64.1.3'] }, c: { UserID: 7, OS: 'linux', Tags: ['tag:server'], TailscaleIPs: ['100.64.1.4'] }, d: { UserID: 7, OS: 'iOS', TailscaleIPs: ['100.64.1.5'] } } }), err: '' }
      return { code: 0, out: '', err: '' }
    })
    return { ts, calls, set: (v: typeof tcp) => (tcp = v) }
  }

  it('lista só os computadores da mesma pessoa', async () => {
    expect(await cli().ts.refresh()).toEqual([{ address: '100.64.1.2', name: 'pc', os: 'windows', online: true }])
    expect(await cli().ts.awake('100.64.1.2')).toBe(true)
    expect(await cli().ts.awake('100.64.1.3')).toBe(false)
  })

  it('publica, republica a própria porta e nunca mexe na de outro programa', async () => {
    const { ts, calls, set } = cli()
    expect(await ts.publish(47610, 5001)).toBe('127.0.0.1:5001')
    expect(await ts.publish(47610, 5002, ['127.0.0.1:5001'])).toBe('127.0.0.1:5002')
    set({ 47610: { TCPForward: '127.0.0.1:3000' } })
    calls.length = 0
    expect(await ts.publish(47610, 5003, ['127.0.0.1:5002'])).toBeNull()
    expect(ts.info.error).toContain('outro programa')
    expect(await ts.unpublish(47610, ['127.0.0.1:5002'])).toBe(true)
    expect(calls.every((c) => c === 'serve status --json')).toBe(true)
  })

  it('anota a porta antes de publicar, e só quando vai mesmo publicar', async () => {
    const { ts, calls, set } = cli()
    const noted: string[] = []
    const note = (t: string) => noted.push(`${t} depois de ${calls.filter((c) => c.startsWith('serve --bg')).length}`)
    await ts.publish(47610, 5001, undefined, note)
    await ts.publish(47610, 5001, undefined, note)
    set({ 47610: { TCPForward: '127.0.0.1:3000' } })
    await ts.publish(47610, 5002, undefined, note)
    expect(noted).toEqual(['127.0.0.1:5001 depois de 0'])
  })

  it('na saída do app, desliga a própria porta e deixa a dos outros', () => {
    const run = (forward: string | null) => {
      const calls: string[] = []
      const ts = new Tailscale('darwin', undefined, (args) => {
        calls.push(args.join(' '))
        if (forward === null) throw new Error('parado')
        return JSON.stringify({ TCP: { 47610: { TCPForward: forward } } })
      })
      return [ts.unpublishNow(47610, ['127.0.0.1:5001']), calls.filter((c) => c.endsWith('off')).length]
    }
    expect(run('127.0.0.1:5001')).toEqual([true, 1])
    expect(run('127.0.0.1:3000')).toEqual([true, 0])
    expect(run(null)).toEqual([false, 0])
  })

  it('sem resposta do Tailscale, a porta continua anotada como nossa', async () => {
    const quiet = cli({ 'serve status': () => ({ out: '' }) })
    expect(await quiet.ts.unpublish(47610, ['127.0.0.1:5001'])).toBe(false)
    const stuck = cli({ 'serve --tcp=47610 off': () => ({ code: 1 }) })
    stuck.set({ 47610: { TCPForward: '127.0.0.1:5001' } })
    expect(await stuck.ts.unpublish(47610, ['127.0.0.1:5001'])).toBe(false)
  })

  it('explica o Serve desligado na rede e guarda a página que resolve', async () => {
    const { ts } = cli({ 'serve --bg': () => ({ code: -1, out: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n   https://login.tailscale.com/f/serve?node=abc\n' }) })
    expect(await ts.publish(47610, 5001)).toBeNull()
    expect(ts.info).toMatchObject({ link: 'https://login.tailscale.com/f/serve?node=abc' })
  })

  it('aparelho com tag ou de outra pessoa não é seu', async () => {
    const as = (ID: number, Tags?: string[]) => cli({ whois: () => ({ out: JSON.stringify({ Node: { ComputedName: 'x', Tags }, UserProfile: { ID } }) }) }).ts.mine('100.64.1.2')
    expect(await as(7)).toMatchObject({ name: 'x' })
    expect(await as(8)).toBeNull()
    expect(await as(7, ['tag:server'])).toBeNull()
    // Sem resposta não é um não.
    expect(await cli({ whois: () => ({ out: 'nada' }) }).ts.mine('100.64.1.2')).toBeUndefined()
  })
})

describe('a chave deste computador', () => {
  it('fica selada, com modo 600, e fora dos backups', () => {
    const dir = newDir()
    const store = new RemoteStore(dir, sealer, 'darwin')
    const me = store.me()
    const text = readFileSync(join(dir, REMOTE_FILE), 'utf8')
    const der = (me.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64')
    expect(text).not.toContain(der)
    if (process.platform !== 'win32') expect(statSync(join(dir, REMOTE_FILE)).mode & 0o777).toBe(0o600)
    expect(DATA_FILES as readonly string[]).not.toContain(REMOTE_FILE)
    expect(new RemoteStore(dir, sealer, 'darwin').me().publicKey).toBe(me.publicKey)
  })

  it('sem cofre, explica e não cria chave', () => {
    expect(() => newStore('Mac', { ...sealer, isEncryptionAvailable: () => false }).me()).toThrow('cofre')
    const linux = new RemoteStore(newDir(), { ...sealer, getSelectedStorageBackend: () => 'basic_text' }, 'linux')
    expect(linux.vault()).toBe(false)
  })
})

describe('o serviço inteiro', () => {
  const desk = (name: string, port: number, peers: string, agents: { now: AgentSummary[] }, office = () => source({ agents: agents.now, requests: [], results: [] })) => {
    const events: OfficeEvent[] = []
    const notices: string[] = []
    const d = new RemoteDesk({
      store: newStore(name),
      tailscale: new Tailscale('darwin', async () => ({ code: 0, out: '', err: '' })),
      office,
      broadcast: (e) => events.push(e),
      notify: (t) => notices.push(t),
      platform: 'darwin',
      direct: { port, devices: [{ name: 'outro', address: peers, os: 'dev', online: true }] },
    })
    cleanup.push(() => d.stop())
    return { d, events, notices }
  }
  const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)) }) })

  it('sem par, abrir o app não toca no cofre nem no Tailscale', () => {
    const touched: string[] = []
    const spy = { ...sealer, isEncryptionAvailable: () => (touched.push('cofre'), true) }
    const d = new RemoteDesk({
      store: newStore('Mac', spy),
      tailscale: new Tailscale('darwin', async (args) => (touched.push(args.join(' ')), { code: 0, out: '', err: '' })),
      office: () => source(),
      broadcast: () => touched.push('evento'),
      notify: () => undefined,
      platform: 'darwin',
    })
    d.start()
    d.state()
    d.onEvent({ type: 'squads', squads: [] })
    d.wake()
    d.stop()
    expect(touched).toEqual([])
  })

  it('a anotação da porta guarda o destino antigo e o novo até o Tailscale confirmar', async () => {
    const store = newStore('PC')
    store.add({ key: newStore('Mac').me().publicKey, name: 'Mac', platform: 'darwin', address: '100.64.1.2', port: 1, pairedAt: 1, level: 'view', floors: [], watch: false })
    store.published = { port: 47610, targets: ['127.0.0.1:5001'] }
    let tcp: string | null = '127.0.0.1:5001'
    let answers = true
    const during: string[][] = []
    const d = new RemoteDesk({
      store,
      tailscale: new Tailscale('darwin', async (args) => {
        const line = args.join(' ')
        if (!answers) return { code: 1, out: '', err: '' }
        if (line === 'serve status --json') return { code: 0, out: JSON.stringify(tcp ? { TCP: { 47610: { TCPForward: tcp } } } : {}), err: '' }
        if (line.startsWith('status')) return { code: 0, out: JSON.stringify({ BackendState: 'Running', Self: { UserID: 7, HostName: 'eu' } }), err: '' }
        if (line.endsWith('off')) tcp = null
        else if (line.startsWith('serve')) {
          during.push([...store.published!.targets])
          tcp = args.at(-1)!.replace('tcp://', '')
        }
        return { code: 0, out: '', err: '' }
      }),
      office: () => source(),
      broadcast: () => undefined,
      notify: () => undefined,
      platform: 'darwin',
    })
    cleanup.push(() => d.stop())
    d.start()
    await until(() => store.published?.targets.length === 1 && store.published.targets[0] !== '127.0.0.1:5001')
    expect(during).toEqual([['127.0.0.1:5001', tcp]])
    expect(store.published!.targets).toEqual([tcp])
    // O Tailscale trava bem na hora de fechar a porta: a anotação fica, e a porta sai quando ele volta.
    answers = false
    d.pause(true)
    const settled = () => (d as unknown as { queue: Promise<void> }).queue
    await settled()
    expect(store.published!.targets).toEqual([tcp])
    answers = true
    d.pause(true)
    await settled()
    expect([tcp, store.published]).toEqual([null, undefined])
  })

  it('sem par, nenhuma porta abre e nada é avisado', async () => {
    const port = await freePort()
    const { d, events } = desk('Mac', port, 'x', { now: [] })
    d.start()
    await new Promise((r) => setTimeout(r, 100))
    await expect(new Promise((_, no) => connect(port, '127.0.0.1').on('error', no))).rejects.toThrow('ECONNREFUSED')
    expect(events).toEqual([])
  })

  it('pareia nos dois sentidos, mostra, pausa e esquece', async () => {
    const [pm, pp] = [await freePort(), await freePort()]
    const agents = { now: [agent({ project: 'loja' })] }
    const mac = desk('Mac', pm, `127.0.0.1:${pp}`, { now: [agent({ id: 'm1', name: 'Turing', project: 'cofre' })] })
    const pc = desk('PC', pp, `127.0.0.1:${pm}`, agents)
    const { code } = await pc.d.offer()
    const job = mac.d.pair(`127.0.0.1:${pp}`, code.toLowerCase(), ['cofre', 'nao-existe'])
    await until(() => !!pc.d.state().offer?.guest)
    // O Mac ofereceu os andares dele: a pergunta na tela diz isso.
    expect(pc.d.state().offer!.guest).toMatchObject({ share: true })
    pc.d.accept(['loja'], true)
    await job
    const pcId = mac.d.state().peers[0].id
    await until(() => mac.d.officesNow()[pcId]?.agents.length === 1)
    // O PC também vê o andar que o Mac ofereceu.
    await until(() => Object.values(pc.d.officesNow())[0]?.agents[0]?.name === 'Turing')
    expect(mac.d.state().peers[0]).toMatchObject({ name: 'PC', link: 'online', watching: true, floors: ['cofre'] })

    pc.d.pause(true)
    await until(() => mac.d.state().peers[0].link !== 'online')
    mac.d.wake()
    await until(() => mac.d.state().peers[0].link === 'closed')
    pc.d.pause(false)
    await until(() => pc.d.state().paused === false)
    await until(() => (mac.d.wake(), mac.d.state().peers[0].link === 'online'))

    mac.d.forget(pcId)
    expect(mac.d.state().peers).toEqual([])
    expect(mac.d.officesNow()).toEqual({})
    expect(mac.events.filter((e) => e.type !== 'remote' && e.type !== 'remote:office')).toEqual([])
  })

  /** Two desks paired, the Mac looking at the PC. */
  const couple = async (agents: AgentSummary[], office: () => ReturnType<typeof source> = () => source({ agents, requests: [], results: [] }), watch = true) => {
    const [pm, pp] = [await freePort(), await freePort()]
    const mac = desk('Mac', pm, `127.0.0.1:${pp}`, { now: [agent({ id: 'm1', project: 'cofre' })] })
    const pc = desk('PC', pp, `127.0.0.1:${pm}`, { now: agents }, office)
    const { code } = await pc.d.offer()
    const job = mac.d.pair(`127.0.0.1:${pp}`, code, ['cofre'])
    await until(() => !!pc.d.state().offer?.guest)
    pc.d.accept(['loja'], watch)
    await job
    const pcId = mac.d.state().peers[0].id
    await until(() => mac.d.officesNow()[pcId]?.floors.length === 1)
    return { mac, pc, pcId }
  }

  it('dizer não aos andares do convidado: ele vê, e nada dele aparece aqui', async () => {
    const { pc } = await couple([agent({ project: 'loja' })], undefined, false)
    expect(pc.d.state().peers[0]).toMatchObject({ level: 'view', watch: false, link: 'off' })
    expect(pc.d.officesNow()).toEqual({})
  })

  it('agentes empilhados aos poucos passam do limite, e a conexão cai', async () => {
    const { mac, pcId } = await couple([agent({ project: 'loja' })])
    const patch = (n: number) => ({ agents: Array.from({ length: 150 }, (_, i) => ({ ...mac.d.officesNow()[pcId].agents[0], id: `peer:${pcId}:${n}-${i}` })) })
    const put = (p: RemotePatch) => (mac.d as unknown as { patch(id: string, p: RemotePatch): boolean }).patch(pcId, p)
    expect(put(patch(1))).toBe(true)
    expect(put(patch(2))).toBe(false)
    expect(mac.d.officesNow()[pcId].agents.length).toBeLessThanOrEqual(REMOTE_LIMITS.agents)
  })

  it('cem resultados de uma vez viram poucos avisos, e o mesmo não avisa duas vezes', async () => {
    let results = [] as ReturnType<typeof source>['results']
    const { mac, pc, pcId } = await couple([], () => source({ agents: [agent({ project: 'loja' })], requests: [], results }))
    const deliver = async (n: number) => {
      results = Array.from({ length: n }, (_, i) => ({ id: `x${i}`, agentId: 'a1', text: 'Pronto', isError: false, costUsd: 0, durationMs: 0, turns: 0, createdAt: 1 }))
      pc.d.onEvent({ type: 'squads', squads: [] })
      await until(() => mac.d.officesNow()[pcId].results.length === n)
    }
    await deliver(2)
    expect(mac.notices).toEqual(Array(2).fill('Ada, em PC, terminou'))
    await deliver(3)
    expect(mac.notices).toHaveLength(3)
    await deliver(100)
    expect(mac.notices).toHaveLength(6)
  })

  it('a janela caiu: os andares de fora saem; na segunda vez, só voltam a pedido', async () => {
    const { mac, pcId } = await couple([agent({ project: 'loja' })])
    mac.d.pageCrashed()
    expect(mac.d.officesNow()).toEqual({})
    mac.d.wake()
    await new Promise((r) => setTimeout(r, 100))
    expect(mac.d.officesNow()).toEqual({})
    mac.d.wake(true)
    await until(() => mac.d.officesNow()[pcId]?.agents.length === 1)
    // O outro lado se cala logo depois de mandar o que derruba: conta do mesmo jeito.
    ;(mac.d as unknown as { patch(id: string, p: null): boolean }).patch(pcId, null)
    mac.d.pageCrashed()
    expect(mac.d as unknown as { rest: unknown; resting: boolean }).toMatchObject({ rest: null, resting: true })
    mac.d.wake(true)
    await until(() => mac.d.officesNow()[pcId]?.agents.length === 1)
  })

  it('queda sem nada de fora na tela não mexe nos outros computadores', async () => {
    const { mac, pcId } = await couple([agent({ project: 'loja' })])
    ;(mac.d as unknown as { patch(id: string, p: null): boolean }).patch(pcId, null)
    mac.d.pageCrashed(Date.now() + 3_600_000)
    expect(mac.d as unknown as { resting: boolean }).toMatchObject({ resting: false })
  })
})
