import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentSummary, Bot, Ledger, LedgerAgent } from '@shared/types'
import { agentHistory, lastSession } from '../src/main/agent-history'
import { copySession, transcript } from '../src/main/sessions'
import { makeBot } from './helpers/bots'

const who = (id: string, lastAt: number, extra: Partial<LedgerAgent> = {}): LedgerAgent => ({ id, name: id.toUpperCase(), cwd: '/loja', firstAt: 1, lastAt, ...extra })
const day = (agents: Record<string, number>) => ({ costUsd: 0, results: 0, turns: 0, durationMs: 0, models: {}, accounts: {}, agents: Object.fromEntries(Object.entries(agents).map(([id, costUsd]) => [id, { costUsd, results: 1, turns: 1, durationMs: 1, models: {}, accounts: {} }])) })
const live = (id: string, extra: Partial<AgentSummary> = {}) => ({ id, name: `${id} agora`, source: 'office', cwd: '/loja', createdAt: 5, look: {}, ...extra }) as AgentSummary

const ledger: Ledger = {
  days: { '/loja': { '2026-12-01': day({ ada: 1, robo: 2 }), '2026-12-02': day({ ada: 0.5 }) } },
  agents: { ada: who('ada', 20, { dismissedAt: 21 }), robo: who('robo', 40), chefe: who('chefe', 50, { role: 'orchestrator' }), cat: who('cat', 60, { category: 'reunioes' }), bob: who('bob', 10) },
  switches: [
    { t: 1, agentId: 'ada', sessionId: 's1', cwd: '/loja', to: 'main', reason: 'start' },
    { t: 2, agentId: 'ada', sessionId: 's2', cwd: '/loja', to: 'main', reason: 'start' },
  ],
}

describe('Agentes e bots do histórico', () => {
  it('junta quem saiu, quem está e os bots, do mais recente ao mais antigo', () => {
    const bot: Bot = { ...makeBot('/loja', { id: 'gabi', name: 'Gabi' }), createdAt: 3, runs: [] }
    const list = agentHistory({ ledger, agents: [live('bob'), live('novo', { createdAt: 30 }), live('term', { source: 'terminal' })], bots: [bot], botAgents: () => ['robo'], projects: [] })
    expect(list.map((p) => [p.kind, p.id, p.spentUsd, p.officeId])).toEqual([
      ['bot', 'gabi', 2, undefined],
      ['agent', 'novo', 0, 'novo'],
      ['agent', 'ada', 1.5, undefined],
      ['agent', 'bob', 0, 'bob'],
    ])
    expect(list.at(-1)!.name).toBe('bob agora')
  })

  it('a última conversa é a da última troca de conta ou sessão', () => {
    expect(lastSession(ledger, 'ada')).toBe('s2')
    expect(lastSession(ledger, 'bob')).toBeUndefined()
  })
})

describe('copiar a conversa', () => {
  it('cria outra sessão ao lado da original, com as mesmas mensagens', async () => {
    const config = mkdtempSync(join(tmpdir(), 'ao-fork-'))
    const before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = config
    try {
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ao-proj-')))
      const dir = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
      mkdirSync(dir, { recursive: true })
      const id = '11111111-2222-4333-8444-555555555555'
      const line = (uuid: string, parentUuid: string | null, type: string, message: unknown) => JSON.stringify({ type, uuid, parentUuid, sessionId: id, cwd, isSidechain: false, userType: 'external', version: '2.1.0', timestamp: '2026-12-01T00:00:00.000Z', message })
      writeFileSync(
        join(dir, `${id}.jsonl`),
        `${line('aaaaaaaa-0000-4000-8000-000000000001', null, 'user', { role: 'user', content: 'arrume o carrinho' })}\n${line('aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001', 'assistant', { id: 'm1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Arrumei.' }] })}\n`,
      )
      const copy = await copySession(id, 'Ada (cópia)')
      expect(copy).not.toBe(id)
      expect(readdirSync(dir).sort()).toEqual([`${id}.jsonl`, `${copy}.jsonl`].sort())
      expect((await transcript(copy)).log.filter((e) => e.kind !== 'system').map((e) => e.text)).toEqual(['arrume o carrinho', 'Arrumei.'])
      await expect(copySession('99999999-2222-4333-8444-555555555555', 'x')).rejects.toThrow('conversa nova')
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = before
    }
  })
})
