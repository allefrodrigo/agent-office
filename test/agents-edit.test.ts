import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// "Editar agente": nome, modelo, permissões e tamanho da sessão depois de contratado.

interface FakeQuery {
  options: Record<string, unknown>
  calls: unknown[][]
  prompts: string[]
  closed: boolean
  emit(msg: unknown): void
}
const queries: FakeQuery[] = []
let refuse = ''

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: string } }>; options: Record<string, unknown> }) => {
    let next: (r: IteratorResult<unknown>) => void = () => undefined
    const q: FakeQuery = { options, calls: [], prompts: [], closed: false, emit: (value) => next({ value, done: false }) }
    queries.push(q)
    void (async () => {
      for await (const m of prompt) q.prompts.push(m.message.content)
    })()
    const control = (name: string) => async (arg: unknown) => {
      if (refuse === name) throw new Error('recusado')
      q.calls.push([name, arg])
    }
    return {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise((r) => (next = r)) }),
      close: () => {
        q.closed = true
        next({ value: undefined, done: true })
      },
      setModel: control('setModel'),
      setPermissionMode: control('setPermissionMode'),
      applyFlagSettings: control('applyFlagSettings'),
      getContextUsage: async () => ({ totalTokens: 50_000, rawMaxTokens: 1_000_000 }),
    }
  },
}))
vi.mock('../src/main/claude-path', () => ({ findClaude: () => '/bin/false' }))
vi.mock('../src/main/git', () => ({ createWorktree: async () => null, changesSince: async () => null, takeSnapshot: async () => null }))

const { Store } = await import('../src/main/store')
const { AgentManager } = await import('../src/main/agents')
const { cliMode } = await import('../src/main/bots/guard')

const flush = () => new Promise((r) => setTimeout(r, 10))
const done = { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0, duration_ms: 1, num_turns: 1 }

async function hired() {
  const m = new AgentManager(new Store())
  const a = await m.hire({ name: 'Ada', cwd: tmpdir(), task: 'faça x', permissionMode: 'default', worktree: false })
  await flush()
  return { m, id: a.id, q: queries[0] }
}

beforeEach(() => {
  app.setPath('userData', mkdtempSync(join(tmpdir(), 'ao-edit-')))
  queries.length = 0
  refuse = ''
})

describe('editar agente', () => {
  it('muda tudo num CLI aberto, sem reiniciar, mesmo trabalhando', async () => {
    const { m, id, q } = await hired()
    const s = await m.edit(id, { name: 'Bia', model: 'sonnet', permissionMode: 'plan', sessionTokens: 200_000 })
    expect(s).toMatchObject({ name: 'Bia', model: 'sonnet', permissionMode: 'plan', sessionTokens: 200_000 })
    expect(q.calls).toEqual([
      ['setPermissionMode', 'plan'],
      ['setModel', 'sonnet'],
      ['applyFlagSettings', { autoCompactWindow: 200_000 }],
    ])
    expect(q.closed).toBe(false)
    await flush()
    expect(m.agent(id)!.context).toEqual({ used: 50_000, max: 200_000, percent: 25 })
  })

  it('volta aos padrões', async () => {
    const { m, id, q } = await hired()
    await m.edit(id, { model: 'opus', sessionTokens: 100_000 })
    q.calls.length = 0
    const s = await m.edit(id, { model: '', sessionTokens: 0 })
    expect(s.model).toBeUndefined()
    expect(s.sessionTokens).toBeUndefined()
    expect(q.calls).toEqual([['setModel', undefined], ['applyFlagSettings', { autoCompactWindow: null }]])
  })

  it('avisa o nome novo uma vez, e não na frente de um comando /', async () => {
    const { m, id, q } = await hired()
    await m.edit(id, { name: 'Bia' })
    m.sendMessage(id, '/context')
    m.sendMessage(id, 'oi')
    m.sendMessage(id, 'de novo')
    await flush()
    expect(q.prompts.slice(1)).toEqual(['/context', expect.stringMatching(/now Bia[\s\S]*oi$/), 'de novo'])
  })

  it('o que o CLI recusa não fica salvo', async () => {
    const { m, id } = await hired()
    refuse = 'setModel'
    await expect(m.edit(id, { permissionMode: 'plan', model: 'fable' })).rejects.toThrow('não aceitou a mudança: recusado')
    expect(m.agent(id)).toMatchObject({ permissionMode: 'plan' })
    expect(m.agent(id)!.model).toBeUndefined()
  })

  it('"Sem pedir nada" espera o trabalho e reabre a mesma conversa', async () => {
    const { m, id, q } = await hired()
    await expect(m.edit(id, { permissionMode: 'bypassPermissions' })).rejects.toThrow('espere Ada terminar')
    expect(m.agent(id)!.permissionMode).toBe('default')
    q.emit(done)
    await flush()
    await m.edit(id, { permissionMode: 'bypassPermissions', sessionTokens: 400_000 })
    expect(q.closed).toBe(true)
    await flush()
    expect(m.getLog(id).filter((e) => e.kind === 'error')).toEqual([])
    m.sendMessage(id, 'segue')
    await flush()
    expect(queries[1].options).toMatchObject({
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      resume: m.agent(id)!.sessionId,
      settings: { autoCompactWindow: 400_000 },
    })
  })

  it('duplicar deixa o original trabalhando e copia os ajustes', async () => {
    const { m, id, q } = await hired()
    await m.edit(id, { permissionMode: 'acceptEdits', model: 'sonnet', sessionTokens: 200_000 })
    const fresh = await m.duplicate(id)
    expect(fresh).toMatchObject({ name: 'Ada 2', status: 'idle', permissionMode: 'acceptEdits', model: 'sonnet', sessionTokens: 200_000, cwd: tmpdir() })
    expect(fresh.sessionId).not.toBe(m.agent(id)!.sessionId)
    expect(m.isBusy(id)).toBe(true)
    expect(q.closed).toBe(false)
    // Com a conversa: a primeira mensagem retoma a cópia, não a sessão do original.
    const session = '11111111-2222-4333-8444-555555555555'
    const same = await m.duplicate(id, session)
    expect(same.name).toBe('Ada 3')
    expect(m.getLog(same.id).map((e) => e.text)).toContain('faça x')
    m.sendMessage(same.id, 'faça y')
    m.sendMessage(fresh.id, 'faça z')
    await flush()
    expect(queries[1].options.resume).toBe(session)
    expect(queries[2].options).toMatchObject({ sessionId: fresh.sessionId })
    expect(queries[2].options.resume).toBeUndefined()
  })

  it('"Sem pedir nada" não é copiado', async () => {
    const m = new AgentManager(new Store())
    const a = await m.summon(tmpdir(), { permissionMode: 'bypassPermissions' }, false)
    expect((await m.duplicate(a.id)).permissionMode).toBe('default')
  })

  it('conversa que recebeu ordens de outro computador volta marcada quando é chamada de novo, e limpar tira a marca', async () => {
    const { m, id } = await hired()
    const sessionId = m.agent(id)!.sessionId!
    m.ledFromAfar(id)
    m.fire(id)
    const back = m.recall(sessionId, tmpdir(), [], { permissionMode: 'default' })
    expect(m.agent(back.id)!.afar).toBe(true)
    m.clearContext(back.id)
    expect(m.agent(back.id)!.afar).toBeUndefined()
    const other = m.recall('99999999-2222-4333-8444-555555555555', tmpdir(), [], { permissionMode: 'default' })
    expect(m.agent(other.id)!.afar).toBeUndefined()
  })

  it('quem volta do histórico mantém o id, o nome e o gasto', async () => {
    const m = new AgentManager(new Store())
    const a = m.recall('11111111-2222-4333-8444-555555555555', tmpdir(), [], { permissionMode: 'default' }, undefined, [], { id: 'velho', name: 'Ada', spentUsd: 3 })
    expect(a).toMatchObject({ id: 'velho', name: 'Ada', spentUsd: 3, look: expect.any(Object) })
    expect(a).not.toHaveProperty('bot')
  })

  it('dormir fecha só quem está parado, e a mensagem seguinte retoma a conversa', async () => {
    const { m, id, q } = await hired()
    expect(m.sleepable()).toEqual([])
    expect(m.sleep(id)).toBe(false)
    q.emit(done)
    await flush()
    expect(m.sleepable().map((a) => a.id)).toEqual([id])
    expect(m.sleep(id)).toBe(true)
    await flush()
    expect(q.closed).toBe(true)
    expect(m.sleepable()).toEqual([])
    expect(m.getLog(id).filter((e) => e.kind === 'error')).toEqual([])
    m.sendMessage(id, 'acorda')
    await flush()
    expect(queries[1].options.resume).toBe(m.agent(id)!.sessionId)
    expect(queries[1].prompts).toEqual(['acorda'])
  })

  it('bots mudam pelo cartão, menos para "Sem pedir nada"; quem saiu não muda', async () => {
    const m = new AgentManager(new Store())
    const bot = await m.summon(tmpdir(), { permissionMode: 'default', sessionTokens: 200_000 }, false, { bot: 'b1', name: 'Gabi', look: {} as never })
    expect(bot.sessionTokens).toBe(200_000)
    m.sendMessage(bot.id, 'oi')
    await flush()
    // Mesmo trabalhando, e com o modo que o CLI de um bot aceita.
    const s = await m.edit(bot.id, { name: 'Gabriela', permissionMode: 'plan', sessionTokens: 0 })
    expect(s).toMatchObject({ name: 'Gabriela', permissionMode: 'plan' })
    expect(s.sessionTokens).toBeUndefined()
    expect(queries[0].calls).toEqual([['setPermissionMode', cliMode('plan')], ['applyFlagSettings', { autoCompactWindow: null }]])
    await expect(m.edit(bot.id, { permissionMode: 'bypassPermissions' })).rejects.toThrow('Bots nunca')
    await expect(m.edit('nada', { name: 'X' })).rejects.toThrow('não está mais')
  })
})
