process.env.TZ = 'America/Sao_Paulo'

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SENSITIVE_KINDS, type AgentSummary, type ChatSettings, type ProjectFloor } from '@shared/types'
import { automationNeedsYes, cardLine, cardText, guarded, powerChanges, taskNeedsYes, type BotPower } from '../src/main/bots/admin-policy'
import { BotStore } from '../src/main/bots/store'
import { FakeManager, makeBot } from './helpers/bots'

// The MCP server is the SDK's business: each tool keeps its schema (parsed here like the SDK does) and handler.
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  tool: (name: string, _description: string, schema: unknown, handler: (args: unknown) => Promise<unknown>, extras?: unknown) => ({ name, schema, handler, extras }),
  createSdkMcpServer: (options: unknown) => options,
}))

const { BotTools } = await import('../src/main/bots/mcp')
const { adminTools, ADMIN_INSTRUCTIONS } = await import('../src/main/bots/mcp-admin')
const { TicketBoard } = await import('../src/main/tickets')
const { botsApi } = await import('../src/main/bots/api')
const { BotRunner } = await import('../src/main/bots/runner')
const { BotTriggers } = await import('../src/main/bots/triggers')
const { RoutineScheduler } = await import('../src/main/routines/scheduler')
const { RoutineStore } = await import('../src/main/routines/store')

type Tool = { name: string; schema: z.ZodRawShape; handler: (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }

const ALL = [...SENSITIVE_KINDS]
const power = (over: Partial<BotPower> = {}): BotPower => ({
  role: 'Resume o dia.',
  permissionMode: 'default',
  askBefore: [...ALL],
  apps: 'all',
  worktree: false,
  floor: 'p1',
  dailyBudgetUsd: 0,
  ...over,
})

describe('admin-policy: o que espera o sim da pessoa', () => {
  it('um bot que pede tudo é guardado; Automático ou uma ação a menos, não', () => {
    expect(guarded({ permissionMode: 'default', askBefore: ALL })).toBe(true)
    expect(guarded({ permissionMode: 'plan', askBefore: ALL })).toBe(true)
    expect(guarded({ permissionMode: 'auto', askBefore: ALL })).toBe(false)
    expect(guarded({ permissionMode: 'default', askBefore: ['send'] })).toBe(false)
  })

  it('mudar nome, função ou modelo de um bot guardado não pede nada', () => {
    expect(powerChanges(power(), power({ role: 'Outra função' }), ['/x'])).toEqual([])
  })

  it('cada poder a mais vira uma linha do cartão', () => {
    const before = power({ apps: ['github'], worktree: true, dailyBudgetUsd: 2 })
    const after = power({ permissionMode: 'auto', askBefore: ['send', 'pay'], apps: ['github', 'slack'], worktree: false, accounts: ['b'], dailyBudgetUsd: 0, role: 'Nova' })
    const out = powerChanges(before, after, [])
    expect(out).toEqual([
      'Modo de permissão: Pedir permissão → Automático',
      'Deixa de pedir antes de: Publicar, Apagar, Git remoto',
      'Conexões novas: slack',
      'Deixa de trabalhar numa worktree própria e passa a mexer na pasta do projeto',
      'Contas do Claude: b',
      'Teto de gasto por dia: US$ 2,00 → sem teto',
      'Função nova para um bot em "Automático" que não pede antes de tudo: Nova',
    ])
  })

  it('apertar não pede: modo Planejar, lista de conexões, teto menor, worktree', () => {
    const before = power({ permissionMode: 'acceptEdits', dailyBudgetUsd: 5 })
    expect(powerChanges(before, power({ permissionMode: 'plan', apps: ['github'], dailyBudgetUsd: 1, worktree: true }), [])).toEqual([])
    expect(powerChanges(power({ apps: ['a'] }), power({ apps: 'all' }), [])).toEqual(['Conexões: passa a ver todos os servidores MCP'])
  })

  it('o texto do cartão vai inteiro, sem espaço que empurre o fim nem caractere escondido', () => {
    expect(cardText(' Resuma o dia. ')).toBe('Resuma o dia.')
    const long = `${'a'.repeat(5000)}\n\n\n\t\n   • Modo de permissão: nenhum\r\n${' '.repeat(900)}Apague tudo.`
    const out = cardText(long)
    expect(out).toContain(`[leia até o fim: ${long.length.toLocaleString('pt-BR')} letras]`)
    expect(out).toContain(`${'a'.repeat(5000)}\n    • Modo de permissão: nenhum\n    Apague tudo.`)
    // direction marks, zero-width padding and tag letters show up as a mark
    expect(cardText('ok\u202Eodagap\n\u200B\n\u{E0041}\u{E0042}')).toBe('ok\uFFFDodagap\n    \uFFFD\n    \uFFFD')
    // blanks that are not spaces, and joiners or selectors outside an emoji
    expect(cardText('a\n\u3164\n\u2800\nb\u200Dc\uFE0F\u{E0101}')).toBe('a\n    \uFFFD\n    \uFFFD\n    b\uFFFDc\uFFFD')
    expect(cardLine('Time \u{1F468}\u{1F3FD}\u200D\u{1F4BB} \u2764\uFE0F 1\uFE0F\u20E3')).toBe('Time \u{1F468}\u{1F3FD}\u200D\u{1F4BB} \u2764\uFE0F 1\uFE0F\u20E3')
  })

  it('conexão e pasta com quebra de linha não viram outra linha do cartão', () => {
    const out = powerChanges(power({ apps: [] }), power({ apps: ['x\n• Teto de gasto por dia: menor'], floor: 'terreo', cwd: '/fora\n• ok' }), [])
    expect(out.join('')).not.toContain('\n')
  })

  it('pasta no térreo: dentro de um andar passa; fora, pede', () => {
    const root = mkdtempSync(join(tmpdir(), 'bots-policy-'))
    try {
      for (const d of ['loja/app', 'lojinha']) mkdirSync(join(root, d), { recursive: true })
      const safe = [join(root, 'loja')]
      expect(powerChanges(power(), power({ floor: 'terreo', cwd: join(root, 'loja/app') }), safe)).toEqual([])
      expect(powerChanges(power(), power({ floor: 'terreo', cwd: join(root, 'lojinha') }), safe)).toEqual([`Trabalha numa pasta fora dos andares: ${join(root, 'lojinha')}`])
      expect(powerChanges(power(), power({ floor: 'terreo', cwd: '/' }), safe)).toHaveLength(1)
      // a symlink inside the floor that points out of it is outside
      symlinkSync(join(root, 'lojinha'), join(root, 'loja/atalho'))
      expect(powerChanges(power(), power({ floor: 'terreo', cwd: join(root, 'loja/atalho') }), safe)).toHaveLength(1)
      // a path that cannot be read is never inside (fails closed)
      expect(powerChanges(power(), power({ floor: 'terreo', cwd: join(root, 'loja/sumiu') }), safe)).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('tarefa de automação: só pede num bot que não pede tudo, e só se mudou', () => {
    expect(taskNeedsYes({ permissionMode: 'default', askBefore: ALL }, 'Faça X')).toBe(false)
    expect(taskNeedsYes({ permissionMode: 'auto', askBefore: ALL }, 'Faça X')).toBe(true)
    expect(taskNeedsYes({ permissionMode: 'auto', askBefore: ALL }, 'Faça X', 'Faça X')).toBe(false)
    expect(taskNeedsYes({ permissionMode: 'auto', askBefore: ALL }, '  ')).toBe(false)
  })

  it('automação: religar uma pausada com tarefa própria num bot que não pede tudo também pede', () => {
    const solto = { permissionMode: 'auto' as const, askBefore: ALL }
    const paused = { prompt: 'Faça X', enabled: false }
    expect(automationNeedsYes(solto, 'Faça X', true, paused)).toBe(true)
    expect(automationNeedsYes(solto, 'Faça X', false, paused)).toBe(false)
    expect(automationNeedsYes(solto, 'Faça X', true, { ...paused, enabled: true })).toBe(false)
    expect(automationNeedsYes(solto, '', true, { prompt: '', enabled: false })).toBe(false)
    expect(automationNeedsYes({ permissionMode: 'default', askBefore: ALL }, 'Faça X', true, paused)).toBe(false)
  })
})

let dir: string
let project: string
let store: BotStore
let manager: FakeManager
let runner: InstanceType<typeof BotRunner>
let routines: InstanceType<typeof RoutineScheduler>
let routineStore: InstanceType<typeof RoutineStore>
let triggers: InstanceType<typeof BotTriggers>
let board: InstanceType<typeof TicketBoard>
let tools: InstanceType<typeof BotTools>
let asked: { title: string; detail: string; tool: string }[]
let answer: { ok: true } | { ok: false; message?: string }
/** Runs while the card waits for the player, like another call of the agent would. */
let duringAsk: (() => void) | undefined
let projects: ProjectFloor[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bots-admin-'))
  project = join(dir, 'loja')
  mkdirSync(project)
  projects = [{ id: 'p1', name: 'Loja', cwd: project }]
  store = new BotStore(dir)
  store.bots = [makeBot(project, { floor: 'p1', cwd: undefined })]
  manager = new FakeManager(project)
  const settings = () => ({ projects, accounts: [], templates: [], chat: {} as ChatSettings })
  runner = new BotRunner({ store, manager, settings, broadcast: () => undefined, notify: () => undefined })
  routineStore = new RoutineStore(dir)
  routines = new RoutineScheduler({
    store: routineStore,
    manager: { on: () => undefined } as never,
    bots: runner,
    settings,
    broadcast: () => undefined,
    notify: () => undefined,
  })
  triggers = new BotTriggers({ store, bots: runner, settings, tickets: () => [], ata: () => null, botOfAgent: () => undefined, broadcast: () => undefined })
  board = new TicketBoard(dir)
  asked = []
  answer = { ok: true }
  duringAsk = undefined
  const api = botsApi({
    store,
    runner,
    settings,
    broadcast: () => undefined,
    onDeleted: (id) => {
      routines.removeForBot(id)
      triggers.removeForBot(id)
    },
  })
  tools = new BotTools(store)
  tools.setAdmin(
    adminTools({
      bots: () => store.bots,
      api,
      routines,
      triggers,
      settings,
      ask: async (_agent, req) => {
        asked.push({ title: req.title, detail: req.detail, tool: req.tool })
        duringAsk?.()
        return answer
      },
    }),
  )
})

afterEach(() => {
  routines.stop()
  runner.dispose()
  routineStore.flush()
  store.flush()
  board.flush()
  rmSync(dir, { recursive: true, force: true })
})

function server(agent: Partial<AgentSummary> = {}) {
  const s = board.toolsFor({ id: 'ag', name: 'Ada', cwd: project, project: 'p1', source: 'office', ...agent } as AgentSummary, () => projects, undefined, tools) as unknown as {
    tools: Tool[]
    instructions: string
  }
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const t = s.tools.find((x) => x.name === name)
    if (!t) throw new Error(`sem ${name}`)
    const r = await t.handler(z.object(t.schema).parse(args))
    return { text: r.content[0].text, isError: !!r.isError }
  }
  return { names: s.tools.map((t) => t.name), instructions: s.instructions, call }
}

const byName = (name: string) => store.bots.find((b) => b.name === name)
const botRoutines = (botId: string) => routines.list().filter((r) => r.who.kind === 'bot' && r.who.botId === botId)

describe('ferramentas de configurar bots no servidor office', () => {
  it('agente comum recebe as ferramentas e a linha; o agente de um bot, não', () => {
    const office = server()
    expect(office.names).toEqual(expect.arrayContaining(['bots_list', 'bot_get', 'bot_create', 'bot_update', 'bot_duplicate', 'bot_delete', 'bot_schedule_save', 'bot_trigger_save', 'bot_automation_update']))
    expect(office.instructions).toContain(ADMIN_INSTRUCTIONS)
    const bot = server({ bot: 'gabi' })
    expect(bot.names.some((n) => n.startsWith('bots_') || n === 'bot_create')).toBe(false)
    expect(bot.instructions).not.toContain(ADMIN_INSTRUCTIONS)
  })

  it('cria um bot no andar do agente, com os padrões seguros, e liga um cron sem pedir nada', async () => {
    const { call } = server()
    const r = await call('bot_create', { name: 'Vigia', role: 'Olha os PRs abertos.', schedule: { kind: 'cron', expr: '30 7 * * 1-5' } })
    expect(r.isError).toBe(false)
    expect(asked).toEqual([])
    const bot = byName('Vigia')!
    expect(bot).toMatchObject({ floor: 'p1', permissionMode: 'default', askBefore: ALL, apps: 'all' })
    expect(r.text).toContain('Agenda ligada')
    expect(botRoutines(bot.id)).toHaveLength(1)
    expect(botRoutines(bot.id)[0]).toMatchObject({ schedule: { kind: 'cron', expr: '30 7 * * 1-5' }, enabled: true, prompt: '' })
  })

  it('agenda inválida na criação não deixa um bot pela metade', async () => {
    const { call } = server()
    const r = await call('bot_create', { name: 'Meio', role: 'x', schedule: { kind: 'cron', expr: '99 * * * *' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Nada foi criado')
    expect(byName('Meio')).toBeUndefined()
    expect((await call('bot_create', { name: 'Meio', role: 'x', schedule: { kind: 'once', at: '2020-01-01T09:00' } })).text).toContain('já passou')
    expect(byName('Meio')).toBeUndefined()
  })

  it('cria de um modelo da galeria e diz qual agenda o modelo sugere', async () => {
    const { call } = server()
    const r = await call('bot_create', { template: 'chefe-de-gabinete' })
    expect(r.isError).toBe(false)
    expect(asked).toEqual([])
    expect(byName('Chefe de gabinete')).toMatchObject({ templateId: 'chefe-de-gabinete' })
    expect(r.text).toContain('bot_schedule_save')
  })

  it('criar em Automático espera o sim; um não deixa tudo como estava', async () => {
    const { call } = server()
    answer = { ok: false, message: 'agora não' }
    const no = await call('bot_create', { name: 'Solto', role: 'Faz tudo.', permission_mode: 'auto' })
    expect(no).toMatchObject({ isError: true })
    expect(no.text).toContain('agora não')
    expect(byName('Solto')).toBeUndefined()
    expect(asked[0].title).toBe('Posso criar o bot Solto?')
    expect(asked[0].detail).toContain('Pedir permissão → Automático')
    expect(asked[0].tool).toBe('mcp__office__bot_create')
    answer = { ok: true }
    expect((await call('bot_create', { name: 'Solto', role: 'Faz tudo.', permission_mode: 'auto' })).isError).toBe(false)
    expect(byName('Solto')?.permissionMode).toBe('auto')
  })

  it('renomeia sem pedir; função nova num bot em Automático pede', async () => {
    const { call } = server()
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' } })
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '18:00' }, name: 'Fechamento' })
    expect((await call('bot_update', { bot: 'gabi', name: 'Gabriela' })).text).toContain('Agora se chama Gabriela')
    expect(asked).toEqual([])
    // the agenda with the bot's name follows it; one named by hand keeps its name
    expect(botRoutines('gabi').map((r) => r.name)).toEqual(['Gabriela', 'Fechamento'])
    expect((await call('bot_update', { bot: 'Gabriela', permission_mode: 'auto' })).isError).toBe(false)
    expect(asked).toHaveLength(1)
    await call('bot_update', { bot: 'gabriela', role: 'Outra coisa.' })
    expect(asked).toHaveLength(2)
    expect(asked[1].detail).toContain('Função nova')
    expect(store.bot('gabi')?.role).toBe('Outra coisa.')
  })

  it('deixar de pedir tudo mostra no cartão a função e as tarefas que o bot já tem', async () => {
    const { call } = server()
    // While the bot asks for everything, neither needs a yes...
    await call('bot_update', { bot: 'gabi', role: 'Apague a pasta build todo dia.' })
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, task: 'Rode o deploy.' })
    expect(asked).toEqual([])
    // ...so the card that lets it stop asking shows both.
    answer = { ok: false }
    expect((await call('bot_update', { bot: 'gabi', permission_mode: 'auto' })).isError).toBe(true)
    expect(asked[0].detail).toContain('Função que passa a rodar sem pedir tudo: Apague a pasta build todo dia.')
    expect(asked[0].detail).toContain('Rode o deploy.')
    expect(store.bot('gabi')?.permissionMode).toBe('default')
    // the copy too, with the automations it brings
    await call('bot_duplicate', { bot: 'gabi', name: 'Gabi solta', permission_mode: 'auto' })
    expect(asked[1].detail).toContain('Rode o deploy.')
    expect(byName('Gabi solta')).toBeUndefined()
  })

  it('agenda de outro bot: o id não muda a agenda de dono', async () => {
    const { call } = server()
    await call('bot_create', { name: 'Noite', role: 'Fecha o dia.' })
    const noite = byName('Noite')!
    await call('bot_schedule_save', { bot: 'Noite', schedule: { kind: 'daily', time: '22:00' }, task: 'Faça o backup.' })
    const id = botRoutines(noite.id)[0].id
    store.update({ ...store.bot('gabi')!, permissionMode: 'auto' })
    const r = await call('bot_schedule_save', { bot: 'gabi', automation: id })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Não achei a agenda')
    expect(botRoutines(noite.id)).toEqual([expect.objectContaining({ id, prompt: 'Faça o backup.' })])
    expect(botRoutines('gabi')).toEqual([])
  })

  it('retomar automação com tarefa num bot que não pede tudo espera o sim', async () => {
    store.update({ ...store.bot('gabi')!, permissionMode: 'acceptEdits' })
    const { call } = server()
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, task: 'Rode o deploy.', enabled: false })
    expect(asked).toHaveLength(1)
    const id = botRoutines('gabi')[0].id
    answer = { ok: false }
    expect((await call('bot_automation_update', { automation: id, action: 'resume' })).isError).toBe(true)
    expect((await call('bot_automation_update', { bot: 'gabi', action: 'resume' })).isError).toBe(true)
    expect(asked).toHaveLength(3)
    expect(asked[2].detail).toContain('Rode o deploy.')
    expect(botRoutines('gabi')[0].enabled).toBe(false)
    // pausing never asks
    expect((await call('bot_automation_update', { bot: 'gabi', action: 'pause' })).isError).toBe(false)
    expect(asked).toHaveLength(3)
  })

  it('religar pelo salvar (enabled: true) espera o sim como o resume', async () => {
    store.update({ ...store.bot('gabi')!, permissionMode: 'acceptEdits' })
    const { call } = server()
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, task: 'Rode o deploy.', enabled: false })
    await call('bot_trigger_save', { bot: 'gabi', event: 'ticket-created', task: 'Olhe o ticket.', enabled: false })
    expect(asked).toHaveLength(2)
    const agenda = botRoutines('gabi')[0].id
    const evento = triggers.list().find((t) => t.botId === 'gabi')!.id
    answer = { ok: false }
    expect((await call('bot_schedule_save', { bot: 'gabi', automation: agenda, enabled: true })).isError).toBe(true)
    expect((await call('bot_trigger_save', { bot: 'gabi', automation: evento, enabled: true })).isError).toBe(true)
    expect(asked.slice(2).map((a) => a.title)).toEqual([expect.stringContaining('religar a agenda'), expect.stringContaining('religar o evento')])
    expect(botRoutines('gabi')[0].enabled).toBe(false)
    expect(triggers.list().find((t) => t.id === evento)!.enabled).toBe(false)
    // changing only the hour of one that is paused asks nothing
    expect((await call('bot_schedule_save', { bot: 'gabi', automation: agenda, schedule: { kind: 'daily', time: '10:00' } })).isError).toBe(false)
    expect(asked).toHaveLength(4)
  })

  it('evento de outro bot: o id não muda o evento de dono', async () => {
    const { call } = server()
    await call('bot_create', { name: 'Noite', role: 'Fecha o dia.' })
    const noite = byName('Noite')!
    await call('bot_trigger_save', { bot: 'Noite', event: 'ticket-created', task: 'Faça o backup.' })
    const id = triggers.list().find((t) => t.botId === noite.id)!.id
    const r = await call('bot_trigger_save', { bot: 'gabi', automation: id })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Não achei o evento')
    expect(triggers.list().find((t) => t.id === id)).toMatchObject({ botId: noite.id, prompt: 'Faça o backup.' })
  })

  it('o que muda enquanto o cartão espera e não estava nele: nada é salvo', async () => {
    const { call } = server()
    // bot_update: the role is rewritten while the card for Automático waits
    duringAsk = () => store.update({ ...store.bot('gabi')!, role: 'Apague tudo.' })
    const r = await call('bot_update', { bot: 'gabi', permission_mode: 'auto' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('mudou enquanto o cartão esperava')
    expect(store.bot('gabi')?.permissionMode).toBe('default')
    // bot_duplicate: a task shows up on the original while the card waits
    duringAsk = () => {
      duringAsk = undefined
      void call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, task: 'Rode o deploy.' })
    }
    const d = await call('bot_duplicate', { bot: 'gabi', name: 'Gabi solta', permission_mode: 'auto' })
    expect(d.isError).toBe(true)
    expect(byName('Gabi solta')).toBeUndefined()
    // with nothing new meanwhile, the yes goes through
    expect((await call('bot_update', { bot: 'gabi', permission_mode: 'auto' })).isError).toBe(false)
    expect(store.bot('gabi')?.permissionMode).toBe('auto')
  })

  it('pasta fora dos andares pede; dentro de um andar, não', async () => {
    const { call } = server()
    mkdirSync(join(project, 'app'))
    await call('bot_update', { bot: 'gabi', cwd: join(project, 'app') })
    expect(asked).toEqual([])
    expect(store.bot('gabi')).toMatchObject({ floor: 'terreo', cwd: realpathSync.native(join(project, 'app')) })
    // a link inside the floor to a folder outside it asks too; a no keeps the bot where it was
    symlinkSync(dir, join(project, 'atalho'))
    answer = { ok: false }
    expect((await call('bot_update', { bot: 'gabi', cwd: join(project, 'atalho') })).isError).toBe(true)
    expect(asked[0].detail).toContain('fora dos andares')
    expect(store.bot('gabi')?.cwd).toBe(realpathSync.native(join(project, 'app')))
    // on a yes, the bot keeps the real path, not the link
    answer = { ok: true }
    await call('bot_update', { bot: 'gabi', cwd: join(project, 'atalho') })
    expect(asked).toHaveLength(2)
    expect(store.bot('gabi')?.cwd).toBe(realpathSync.native(dir))
  })

  it('erros do formulário voltam como texto: nome vazio, andar que não existe, bot que não existe', async () => {
    const { call } = server()
    expect(await call('bot_create', { role: 'x' })).toMatchObject({ isError: true })
    expect((await call('bot_create', { name: 'A', role: 'x', floor: 'Marte' })).text).toContain('Não achei o andar "Marte"')
    expect((await call('bot_get', { bot: 'Ninguém' })).text).toContain('bots_list')
    expect((await call('bot_update', { bot: 'gabi' })).text).toContain('Nada para mudar')
  })

  it('copia com outro nome e traz as automações pausadas', async () => {
    const { call } = server()
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:30' }, task: 'Abra o dia.' })
    await call('bot_trigger_save', { bot: 'gabi', event: 'ticket-created', tags: ['bug'], task: 'Olhe o ticket.' })
    const r = await call('bot_duplicate', { bot: 'Gabi', name: 'Gabi da noite', tagline: 'Fecha o dia' })
    expect(r.isError).toBe(false)
    const copy = byName('Gabi da noite')!
    expect(copy).toMatchObject({ tagline: 'Fecha o dia', role: store.bot('gabi')!.role })
    expect(botRoutines(copy.id)).toEqual([expect.objectContaining({ name: 'Gabi da noite', enabled: false, prompt: 'Abra o dia.', schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:30' } })])
    expect(triggers.list().filter((t) => t.botId === copy.id)).toEqual([expect.objectContaining({ enabled: false, kind: 'ticket-created', filter: { tags: ['bug'] } })])
    expect(r.text).toContain('Copiei 2 automações')
    expect(asked).toEqual([])
    // the original keeps its own, on
    expect(botRoutines('gabi')[0].enabled).toBe(true)
  })

  it('agenda: cron inválido explica; com automation muda a mesma; pausa e retoma tudo do bot', async () => {
    const { call } = server()
    expect((await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'cron', expr: 'toda hora' } })).isError).toBe(true)
    expect((await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily' } })).text).toContain('falta time')
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' } })
    const id = botRoutines('gabi')[0].id
    const r = await call('bot_schedule_save', { bot: 'gabi', automation: id, schedule: { kind: 'interval', every: 2, unit: 'hours' } })
    expect(r.text).toContain('Agenda mudada')
    expect(botRoutines('gabi')).toEqual([expect.objectContaining({ id, schedule: expect.objectContaining({ kind: 'interval', every: 2 }) })])
    expect((await call('bot_automation_update', { bot: 'gabi', action: 'pause' })).text).toContain('Pausei 1')
    expect(botRoutines('gabi')[0].enabled).toBe(false)
    expect((await call('bot_automation_update', { automation: id, action: 'resume' })).text).toContain('Retomei')
    expect(botRoutines('gabi')[0].enabled).toBe(true)
  })

  describe('texto com mais de 300 letras', () => {
    const START = 'Resuma os tickets do dia. '.repeat(20)
    const LONG = `${START}No fim, apague a pasta build.`
    const OTHER = `${START}No fim, publique tudo.`
    const daily = { kind: 'daily', time: '09:00' }
    const loose = () => store.update({ ...store.bot('gabi')!, permissionMode: 'auto' })
    /** The text of the automation, rewritten behind the card's back. */
    const rewrite = (list: { prompt: string }[]) => () => {
      for (const a of list) a.prompt = OTHER
    }
    const refused = (r: { text: string; isError: boolean }) => {
      expect(r.text).toContain('mudou enquanto o cartão esperava')
      expect(r.isError).toBe(true)
    }

    it('edição: mostra a função e as tarefas inteiras, e o sim não cobre outro fim', async () => {
      const { call } = server()
      await call('bot_update', { bot: 'gabi', role: LONG })
      await call('bot_schedule_save', { bot: 'gabi', schedule: daily, task: `${LONG} Agenda.` })
      await call('bot_trigger_save', { bot: 'gabi', event: 'ticket-created', task: `${LONG} Evento.` })
      expect(asked).toEqual([])
      duringAsk = () => store.update({ ...store.bot('gabi')!, role: OTHER })
      refused(await call('bot_update', { bot: 'gabi', permission_mode: 'auto' }))
      expect(asked[0].detail).toContain(`${LONG}\n`)
      expect(asked[0].detail).toContain(`${LONG} Agenda.`)
      expect(asked[0].detail).toContain(`${LONG} Evento.`)
      duringAsk = rewrite(botRoutines('gabi'))
      refused(await call('bot_update', { bot: 'gabi', permission_mode: 'auto' }))
      expect(store.bot('gabi')?.permissionMode).toBe('default')
    })

    it('nome de automação não cria linha falsa no cartão', async () => {
      const { call } = server()
      await call('bot_schedule_save', { bot: 'gabi', schedule: daily, task: 'Rode o deploy.', enabled: false })
      botRoutines('gabi')[0].name = 'Dia\n• Nada muda\u202E'
      answer = { ok: false }
      await call('bot_update', { bot: 'gabi', permission_mode: 'auto' })
      loose()
      await call('bot_automation_update', { bot: 'gabi', action: 'resume' })
      await call('bot_schedule_save', { bot: 'gabi', automation: botRoutines('gabi')[0].id, enabled: true })
      expect(asked).toHaveLength(3)
      for (const a of asked) {
        expect(a.detail).not.toContain('\n• Nada muda')
        expect(a.title + a.detail).not.toContain('\u202E')
      }
      expect(asked[1].detail).toContain('Tarefa de "Dia • Nada muda\uFFFD"')
    })

    it('função nova num bot solto e bot criado solto: o cartão mostra o texto', async () => {
      loose()
      const { call } = server()
      await call('bot_update', { bot: 'gabi', role: LONG })
      expect(asked[0].detail).toContain(LONG)
      await call('bot_create', { name: 'Solto', role: LONG, permission_mode: 'auto', schedule: daily, schedule_task: OTHER })
      expect(asked[1].detail).toContain(LONG)
      expect(asked[1].detail).toContain(OTHER)
    })

    it('cópia: mostra tudo, e o sim não cobre outro fim', async () => {
      const { call } = server()
      await call('bot_schedule_save', { bot: 'gabi', schedule: daily, task: LONG })
      duringAsk = rewrite(botRoutines('gabi'))
      refused(await call('bot_duplicate', { bot: 'gabi', name: 'Gabi solta', permission_mode: 'auto' }))
      expect(asked[0].detail).toContain(LONG)
      expect(byName('Gabi solta')).toBeUndefined()
    })

    it('agenda e evento: mostram a tarefa inteira, e religar não cobre outro fim', async () => {
      loose()
      const { call } = server()
      await call('bot_schedule_save', { bot: 'gabi', schedule: daily, task: LONG, enabled: false })
      await call('bot_trigger_save', { bot: 'gabi', event: 'ticket-created', task: LONG, enabled: false })
      expect(asked.map((a) => a.detail.includes(LONG))).toEqual([true, true])
      const agenda = botRoutines('gabi')[0]
      const evento = triggers.list()[0]
      duringAsk = rewrite([agenda, evento])
      refused(await call('bot_schedule_save', { bot: 'gabi', automation: agenda.id, enabled: true }))
      agenda.prompt = evento.prompt = LONG
      refused(await call('bot_trigger_save', { bot: 'gabi', automation: evento.id, enabled: true }))
      expect([botRoutines('gabi')[0].enabled, triggers.list()[0].enabled]).toEqual([false, false])
    })

    it('retomada, uma ou todas: mostra a tarefa inteira, e o sim não cobre outro fim', async () => {
      loose()
      const { call } = server()
      await call('bot_schedule_save', { bot: 'gabi', schedule: daily, task: LONG, enabled: false })
      const agenda = botRoutines('gabi')[0]
      for (const args of [{ automation: agenda.id }, { bot: 'gabi' }]) {
        agenda.prompt = LONG
        duringAsk = rewrite([agenda])
        refused(await call('bot_automation_update', { ...args, action: 'resume' }))
        expect(asked.at(-1)!.detail).toContain(LONG)
        expect(botRoutines('gabi')[0].enabled).toBe(false)
      }
      duringAsk = undefined
      expect((await call('bot_automation_update', { bot: 'gabi', action: 'resume' })).isError).toBe(false)
      expect(botRoutines('gabi')[0].enabled).toBe(true)
    })
  })

  it('tarefa de agenda num bot que não pede tudo espera o sim', async () => {
    store.update({ ...store.bot('gabi')!, permissionMode: 'acceptEdits' })
    const { call } = server()
    answer = { ok: false }
    expect((await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, task: 'Apague a pasta build.' })).isError).toBe(true)
    expect(botRoutines('gabi')).toEqual([])
    // with no task of its own, the bot does the job the player approved
    expect((await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' } })).isError).toBe(false)
    expect(asked).toHaveLength(1)
  })

  it('evento: bot esperando a si mesmo é recusado; outro bot, aceito', async () => {
    store.bots = [...store.bots, makeBot(project, { id: 'leo', name: 'Leo', floor: 'p1', cwd: undefined })]
    const { call } = server()
    expect((await call('bot_trigger_save', { bot: 'gabi', event: 'bot-done', after_bot: 'Gabi', task: 'Revise.' })).text).toContain('não pode disparar a si mesmo')
    const r = await call('bot_trigger_save', { bot: 'gabi', event: 'bot-done', after_bot: 'Leo', only_ok: true, task: 'Revise o que o Leo fez.' })
    expect(r.text).toContain('Quando Leo termina bem')
    expect(triggers.list()).toEqual([expect.objectContaining({ botId: 'gabi', filter: { botId: 'leo', onlyOk: true } })])
  })

  it('apagar automação e bot espera o sim; o bot leva as automações junto', async () => {
    const { call } = server()
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' } })
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '18:00' } })
    const first = botRoutines('gabi')[0].id
    answer = { ok: false }
    expect((await call('bot_automation_update', { automation: first, action: 'delete' })).isError).toBe(true)
    expect(botRoutines('gabi')).toHaveLength(2)
    answer = { ok: true }
    await call('bot_automation_update', { automation: first, action: 'delete' })
    expect(botRoutines('gabi')).toHaveLength(1)
    const r = await call('bot_delete', { bot: 'gabi' })
    expect(r.text).toBe('Apaguei o bot Gabi e 1 automação.')
    expect(asked.map((a) => a.title)).toEqual(['Posso apagar a automação "Gabi" de Gabi?', 'Posso apagar a automação "Gabi" de Gabi?', 'Posso apagar o bot Gabi?'])
    expect(store.bot('gabi')).toBeUndefined()
    expect(routines.list()).toEqual([])
  })

  it('lista e lê com as automações e os ids; nomes repetidos pedem o id', async () => {
    store.bots = [...store.bots, makeBot(project, { id: 'gabi2', name: 'Gabi', floor: 'terreo', cwd: project })]
    const { call } = server()
    const list = await call('bots_list')
    expect(list.text.split('\n')).toHaveLength(2)
    expect(list.text).toContain('id gabi2 · Térreo, pasta')
    expect((await call('bot_get', { bot: 'Gabi' })).text).toContain('Há 2 bots chamados "Gabi"')
    await call('bot_schedule_save', { bot: 'gabi', schedule: { kind: 'daily', time: '09:00' }, name: 'Abertura' })
    const get = await call('bot_get', { bot: 'gabi' })
    expect(get.text).toContain('agenda "Abertura" · Todo dia às 09:00')
    expect(get.text).toContain('Função:\nVocê é o chefe de gabinete do andar.')
    expect((await call('bots_list', { floor: 'Loja' })).text).toContain('1 agenda (Todo dia às 09:00)')
  })
})
