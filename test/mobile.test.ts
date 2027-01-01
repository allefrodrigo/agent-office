import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { catchUp, encode, frame, MOBILE_ONE_WAY, MOBILE_RULES, mobileRule, Outbox, unframe, type FromPhone, type ToPhone } from '../src/shared/mobile'
import { officeCalls } from '../src/shared/office-calls'
import type { OfficeEvent, OfficeState } from '../src/shared/types'

const there = (v: unknown): unknown => {
  const { m } = unframe<Extract<ToPhone, { t: 'ok' }>>(frame(1, encode({ t: 'ok', id: 1, v })))
  return m.v
}

describe('valores na linha', () => {
  it('o que o JSON perderia chega igual', () => {
    const v = {
      nada: null,
      lista: [1, undefined, 'três'],
      quando: new Date(1_800_000_000_000),
      mapa: new Map<unknown, unknown>([['a', { b: 1 }], [2, [undefined]]]),
      conjunto: new Set(['x', 'y']),
      bytes: new Uint8Array([0, 1, 254, 255]),
      infinito: Infinity,
      texto: 'ação 🎉 "aspas" \u2028',
    }
    expect(there(v)).toEqual(v)
    expect(there(undefined)).toBeUndefined()
    expect(there(NaN)).toBeNaN()
  })

  it('um ArrayBuffer volta como ArrayBuffer, e uma vista leva só a parte dela', () => {
    const all = new Uint8Array([1, 2, 3, 4]).buffer
    expect(new Uint8Array(there(all) as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(there(new Uint8Array(all, 1, 2))).toEqual(new Uint8Array([2, 3]))
  })

  it('bytes grandes não estouram a pilha', () => {
    const big = new Uint8Array(3_000_000).map((_, i) => i % 251)
    expect(Buffer.compare(there(big) as Uint8Array, big)).toBe(0)
  })

  it('um objeto do app com chave $ não se passa por um valor nosso', () => {
    for (const v of [{ $u: 1 }, { $d: 5 }, { $b: 'AAAA' }, { $o: [['a', 1]] }, { $m: [], a: 1 }]) expect(there(v)).toEqual(v)
  })

  it('uma chave __proto__ não muda o protótipo de ninguém', () => {
    const { m } = unframe<FromPhone>('1 {"t":"send","m":"x","a":[{"__proto__":{"admin":true}}]}')
    const got = (m as unknown as { a: Record<string, unknown>[] }).a[0]
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).admin).toBeUndefined()
  })

  it('recusa o que não é nosso', () => {
    for (const text of ['', 'oi', '{"t":"hi"}', '-1 {"t":"hi"}', '1.5 {"t":"hi"}', 'NaN {"t":"hi"}', '1 null', '1 []', '1 {}', '1 {"t":5}', '1 {"$zzz":1}', '1 {"t":"hi"']) {
      expect(() => unframe(text), text).toThrow()
    }
  })
})

describe('Outbox', () => {
  it('numera, guarda até a confirmação e manda de novo só o que faltou', () => {
    const o = new Outbox()
    expect([o.add('a'), o.add('bb'), o.add('ccc')]).toEqual(['1 a', '2 bb', '3 ccc'])
    expect([o.size, o.bytes]).toEqual([3, 6])
    o.read(2)
    expect(o.again()).toEqual(['3 ccc'])
    expect([o.size, o.bytes]).toEqual([1, 3])
    // Atrasada ou repetida, a confirmação não desfaz nada.
    o.read(1)
    expect(o.size).toBe(1)
    expect(o.add('d')).toBe('4 d')
    o.read(99)
    expect([o.size, o.bytes]).toEqual([0, 0])
  })
})

describe('o que o celular pode chamar', () => {
  it('quem entra no escritório só se decide no computador', () => {
    const closed = Object.entries(MOBILE_RULES).filter(([, r]) => r === 'no').map(([m]) => m)
    // Mudar esta lista é mudar a segurança do celular (ADR 0027): pense antes de tirar um nome.
    expect(closed.sort()).toEqual(
      ['mobileEnable', 'mobileOffer', 'mobileCancelOffer', 'mobileForget', 'remoteDevices', 'remoteOffer', 'remoteCancelOffer', 'remoteAccept', 'remotePair', 'remoteUpdatePeer', 'remotePause'].sort(),
    )
  })

  it('um nome de fora, ou do próprio JavaScript, não tem regra', () => {
    for (const m of ['', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'onEvent', 'office:send', 'Send']) expect(mobileRule(m), m).toBeUndefined()
    expect(mobileRule('send')).toBe('yes')
  })

  it('só duas chamadas não esperam resposta, e as duas são liberadas', () => {
    expect([...MOBILE_ONE_WAY].map((m) => [m, mobileRule(m)])).toEqual([['farWatch', 'yes'], ['reportError', 'yes']])
  })
})

describe('officeCalls: a mesma lista para a janela e para o celular', () => {
  const asked: { how: 'invoke' | 'say'; method: string; args: unknown[] }[] = []
  const calls = officeCalls(
    (method, ...args) => (asked.push({ how: 'invoke', method, args }), Promise.resolve(undefined as never)),
    (method, ...args) => void asked.push({ how: 'say', method, args }),
  ) as unknown as Record<string, (...a: unknown[]) => unknown>

  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
  const main = files('src/main').map((f) => readFileSync(f, 'utf8')).join('\n')
  // `handle('office:x', …)`, ou uma tabela de `'office:x': (…) => …`.
  const registered = (how: 'handle' | 'on') => new Set([...main.matchAll(new RegExp(`(?:\\b${how}\\(\\s*|^\\s+)'office:(\\w+)'`, 'gm'))].map((m) => m[1]))

  it('cada função usa o canal com o nome dela, que é o nome da regra', () => {
    for (const name of Object.keys(calls)) {
      asked.length = 0
      void calls[name]()
      expect(asked.map((a) => a.method), name).toEqual([name])
      expect(mobileRule(name), name).toBeDefined()
    }
  })

  it('toda função que o celular manda ao computador existe lá', () => {
    const handles = registered('handle')
    const ons = registered('on')
    expect(handles.size).toBeGreaterThan(150)
    for (const [name, rule] of Object.entries(MOBILE_RULES)) {
      if (rule === 'here') continue
      asked.length = 0
      void calls[name]()
      const set = asked[0].how === 'say' ? ons : handles
      expect(set.has(name), `office:${name}`).toBe(true)
      expect(MOBILE_ONE_WAY.has(name), name).toBe(asked[0].how === 'say')
    }
  })

  it('o que a janela arruma antes de mandar, o celular manda igual', () => {
    asked.length = 0
    void calls.meetings('andar')
    void calls.send('a1', 'oi')
    expect(asked.map((a) => a.args)).toEqual([[{ floor: 'andar' }], ['a1', 'oi', []]])
  })
})

describe('catchUp: o celular dormiu demais', () => {
  const office = (patch: Record<string, unknown>): OfficeState =>
    ({ agents: [], permissions: [], results: [], tickets: [], bridge: {}, settings: { a: 1 }, usage: [], accounts: [], system: null, squads: [], ledgerToday: {}, onBattery: false, backstage: [], routines: [], macJobs: [], caffeineAwake: false, remote: {}, mobile: {}, offices: {}, ...patch }) as unknown as OfficeState
  const only = (events: OfficeEvent[], ...types: string[]) => events.filter((e) => types.includes(e.type))

  it('tira o que saiu, põe o que chegou e deixa quieto o que não mudou', () => {
    const old = office({
      agents: [{ id: 'fica', s: 1 }, { id: 'muda', s: 1 }, { id: 'sai', s: 1 }],
      permissions: [{ id: 'p1', agentId: 'fica' }],
      results: [{ id: 'r1', agentId: 'muda' }],
      tickets: [{ id: 't1', v: 1 }, { id: 't2' }],
      offices: { mac: {} },
    })
    const now = office({
      agents: [{ id: 'fica', s: 1 }, { id: 'muda', s: 2 }, { id: 'nova', s: 1 }],
      permissions: [{ id: 'p2', agentId: 'nova' }],
      results: [],
      tickets: [{ id: 't1', v: 2 }],
    })
    const events = catchUp(old, now)
    expect(only(events, 'agent:upsert').map((e) => (e as { agent: { id: string } }).agent.id)).toEqual(['muda', 'nova'])
    expect(only(events, 'agent:removed', 'permission:resolved', 'result:acked', 'ticket:removed', 'remote:office')).toEqual([
      { type: 'permission:resolved', requestId: 'p1', agentId: 'fica' },
      { type: 'result:acked', resultId: 'r1', agentId: 'muda' },
      { type: 'agent:removed', agentId: 'sai' },
      { type: 'ticket:removed', ticketId: 't2' },
      { type: 'remote:office', peerId: 'mac', patch: null },
    ])
    expect(only(events, 'ticket:upsert')).toHaveLength(1)
    // O pedido de uma agente nova vem depois dela: o escritório precisa saber quem pede.
    const order = events.map((e) => e.type)
    expect(order.indexOf('permission:new')).toBeGreaterThan(order.lastIndexOf('agent:upsert'))
    expect(order).not.toContain('system')
  })

  it('sem mudança, nenhum agente, pedido ou ticket se mexe', () => {
    const o = office({ agents: [{ id: 'a' }], tickets: [{ id: 't' }], permissions: [{ id: 'p' }], results: [{ id: 'r' }] })
    expect(catchUp(o, structuredClone(o)).filter((e) => /^(agent|ticket|permission|result):/.test(e.type))).toEqual([])
  })
})
