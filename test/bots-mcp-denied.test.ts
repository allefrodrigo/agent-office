import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// O Vigia da API perdia o Sentry: um bot com menos conexões desligava as outras com
// toggleMcpServer, e o CLI grava isso no .claude.json da pasta, para toda sessão ali.
// Agora o CLI do bot começa com elas em deniedMcpServers, que só vale para aquele processo.

const started: { options: Record<string, unknown>; toggles: [string, boolean][] }[] = []
let finishSnapshot: () => void = () => undefined

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, unknown> }) => {
    const run = { options, toggles: [] as [string, boolean][] }
    started.push(run)
    const init = { type: 'system', subtype: 'init', model: 'm', skills: [], plugins: [], mcp_servers: [{ name: 'claude.ai Gmail', status: 'connected' }] }
    let sent = false
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => (sent ? new Promise(() => undefined) : ((sent = true), Promise.resolve({ value: init, done: false }))),
      }),
      toggleMcpServer: async (name: string, on: boolean) => void run.toggles.push([name, on]),
      mcpServerStatus: async () => init.mcp_servers,
      close: () => undefined,
      interrupt: async () => undefined,
    }
  },
}))
vi.mock('../src/main/claude-path', () => ({ findClaude: () => '/bin/false' }))
vi.mock('../src/main/git', () => ({
  createWorktree: async () => null,
  changesSince: async () => null,
  takeSnapshot: () => new Promise((done) => (finishSnapshot = () => done(null))),
}))

const { Store } = await import('../src/main/store')
const { AgentManager } = await import('../src/main/agents')

beforeEach(() => {
  app.setPath('userData', mkdtempSync(join(tmpdir(), 'ao-bots-mcp-')))
  started.length = 0
})

const flush = () => new Promise((r) => setTimeout(r, 10))

/** Hires an agent, marks it as `bot` (when given) before its CLI starts, and returns that CLI. */
async function start(m: InstanceType<typeof AgentManager>, bot?: string) {
  const a = await m.hire({ name: bot ?? 'Ada', cwd: tmpdir(), task: 'rodada', permissionMode: 'default', worktree: false })
  if (bot) a.bot = bot
  finishSnapshot()
  await flush()
  return started[started.length - 1]
}

function manager(apps: Record<string, 'all' | string[]>) {
  const m = new AgentManager(new Store())
  m.botHooks = { prompt: () => undefined, askBefore: () => [], apps: (s) => apps[s.bot ?? ''] ?? [], quietResult: () => false }
  m.configuredMcp = () => ['office', 'sentry', 'foodwise-tickets']
  // The office's own server takes the name office (a stub: the mocked query never reads it).
  m.officeTools = () => ({}) as never
  return m
}

describe('conexões do bot: negadas no início, nada gravado na pasta', () => {
  it('o CLI do bot começa com o que ele não marcou em deniedMcpServers, e nada é desligado', async () => {
    const m = manager({ suporte: ['foodwise-tickets'] })
    const run = await start(m, 'suporte')
    expect(run.options.settings).toEqual({ deniedMcpServers: [{ serverName: 'sentry' }] })
    expect(run.toggles).toEqual([])
  })

  it('o que um CLI carregou (conector do claude.ai) entra na lista do próximo bot', async () => {
    const m = manager({ suporte: ['foodwise-tickets'] })
    await start(m, 'suporte')
    const next = await start(m, 'suporte')
    expect(next.options.settings).toEqual({ deniedMcpServers: [{ serverName: 'claude.ai Gmail' }, { serverName: 'sentry' }] })
    expect(next.toggles).toEqual([])
  })

  it('bot com todas as conexões e agente comum começam sem lista', async () => {
    const m = manager({ vigia: 'all' })
    expect((await start(m, 'vigia')).options.settings).toBeUndefined()
    expect((await start(m)).options.settings).toBeUndefined()
  })
})
