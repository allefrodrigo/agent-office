import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentResult, AgentSummary, LogEntry, OfficeEvent, PeerPatch, PermissionRequest, ProjectFloor } from '@shared/types'
import { askOf, FAR_NOTE, farEntry, inSight, prefixPatch, toPeerId, viewOffice } from '@shared/remote'
import { allows, FAR_LEVEL, FAR_LIMITS, FAR_MODES, type FarCall, type FarMethod } from '@shared/remote-calls'
import { PairedOffices } from '@shared/remote-view'
import { buildMessage } from '../src/main/attachments'
import { log } from '../src/main/log'
import { RemoteDesk } from '../src/main/remote'
import { plainMentions, Refusal, RemoteCommands } from '../src/main/remote/commands'
import { farCallSchema, farReplySchemas } from '../src/main/remote/schema'
import { RemoteStore, type PeerRecord } from '../src/main/remote/store'
import { Tailscale } from '../src/main/remote/tailscale'
import { LEVELS } from '../src/renderer/src/ui/computers/text'
import { acrossGround, DESKS } from '../src/renderer/src/world/layout'
import { agent } from './remote.test'

// Escritórios pareados, etapa 3: what a paired computer may have done here, and that nothing else is.

const project = (id: string): ProjectFloor => ({ id, name: id.toUpperCase(), cwd: `/projetos/${id}` }) as ProjectFloor
const ask = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({ id: 'r2', agentId: 'a2', kind: 'tool', toolName: 'Bash', title: 'Rodar um comando', detail: 'npm test', input: { command: 'npm test' }, canAlwaysAllow: true, createdAt: 5, ...over })
const result = (over: Partial<AgentResult> = {}): AgentResult => ({ id: 'x2', agentId: 'a2', text: 'Pronto', isError: false, costUsd: 1, durationMs: 1, turns: 1, createdAt: 6, ...over })
const line = (id: string, over: Partial<LogEntry> = {}): LogEntry => ({ id, t: 1, kind: 'assistant', text: `linha ${id}`, ...over })
const peer = (over: Partial<PeerRecord> = {}): PeerRecord & { id: string } => ({ id: 'aa', key: 'k', name: 'Mac', platform: 'darwin', address: '1', port: 1, pairedAt: 1, level: 'command', floors: ['loja'], watch: false, ...over })

/** An office that only writes down what it was told to do. */
function office(projects = [project('loja'), project('cofre')]) {
  const now = {
    agents: [agent({ project: undefined }), agent({ id: 'a2', name: 'Grace', project: 'loja', worktree: undefined }), agent({ id: 'a3', name: 'Hedy', project: 'cofre' })] as AgentSummary[],
    requests: [ask(), ask({ id: 'r3', agentId: 'a3' })],
    results: [result(), result({ id: 'x3', agentId: 'a3' })],
    logs: new Map<string, LogEntry[]>(),
  }
  const done: unknown[][] = []
  const led: string[] = []
  const free = { now: true }
  const note = (name: string) => (...a: unknown[]) => void done.push([name, ...a])
  const manager = {
    agent: (id: string) => now.agents.find((a) => a.id === id),
    list: () => now.agents,
    result: (id: string) => now.results.find((r) => r.id === id),
    pendingRequests: () => now.requests,
    getLog: (id: string) => now.logs.get(id) ?? [],
    sendMessage: note('sendMessage'),
    interrupt: async (id: string) => void done.push(['interrupt', id]),
    compact: (id: string) => free.now && !!done.push(['compact', id]),
    ledFromAfar: (id: string) => void led.push(id),
    clearContext: note('clearContext'),
    ackResult: note('ackResult'),
    respond: (...a: unknown[]) => {
      done.push(['respond', ...a])
      now.requests = now.requests.filter((r) => r.id !== (a[0] as { requestId: string }).requestId)
    },
    hire: async (q: { name: string }) => (done.push(['hire', q]), agent({ id: 'novo', name: q.name || 'Ada' })),
    summon: async (...a: unknown[]) => (done.push(['summon', ...a]), agent({ id: 'novo', name: 'Ada' })),
    fire: note('fire'),
    setChanges: note('setChanges'),
  }
  const said: string[] = []
  const clock = { now: 1_000_000 }
  const commands = new RemoteCommands({ manager: manager as never, settings: () => ({ projects, accounts: [] }), acked: () => undefined, did: (_p, t) => said.push(t), now: () => clock.now })
  return { now, done, led, free, said, clock, commands }
}
const orders: { [M in FarMethod]: Extract<FarCall, { method: M }>['args'] } = {
  send: { agentId: 'a2', text: 'oi' },
  interrupt: { agentId: 'a2' },
  ack: { resultId: 'x2' },
  result: { resultId: 'x2' },
  hire: { floor: 'loja', name: 'Ada', task: 'faça', permissionMode: 'default' },
  respond: { requestId: 'r2', behavior: 'allow' },
  compact: { agentId: 'a2' },
  clear: { agentId: 'a2' },
  diff: { resultId: 'x2', path: 'a.ts' },
  commit: { resultId: 'x2', message: 'm' },
  fire: { agentId: 'a2' },
}
const call = <M extends FarMethod>(method: M, args: object = {}): FarCall => ({ method, args: { ...orders[method], ...args } }) as FarCall
const METHODS = Object.keys(orders) as FarMethod[]

describe('o que dá para pedir de longe', () => {
  it('é esta lista, e uma função nova do app não entra nela sozinha', () => {
    expect(FAR_LEVEL).toEqual({ send: 'talk', interrupt: 'talk', ack: 'talk', result: 'talk', hire: 'command', respond: 'command', compact: 'command', clear: 'command', diff: 'command', commit: 'command', fire: 'command' })
    expect(Object.keys(farReplySchemas).sort()).toEqual([...METHODS].sort())
    for (const m of METHODS) expect(farCallSchema.safeParse(call(m)).success, m).toBe(true)
    for (const method of ['runCommand', 'updateSettings', 'openTerminal', 'addAccount', 'constructor', '__proto__', '']) expect(farCallSchema.safeParse({ method, args: {} }).success, method).toBe(false)
  })

  it('nunca "Sem pedir nada", "Sempre permitir", pasta, conta nem caminho de arquivo', () => {
    expect(FAR_MODES).not.toContain('bypassPermissions')
    const bad: FarCall[] = [
      call('hire', { permissionMode: 'bypassPermissions' }),
      call('hire', { cwd: '/' }),
      call('hire', { accounts: ['x'] }),
      call('respond', { behavior: 'allow_always' }),
      call('send', { files: [{ name: 'a', path: '/etc/passwd' }] }),
      call('send', { files: [{ name: 'a', path: '/etc/passwd', dataBase64: 'YQ==' }] }),
      call('send', { text: 'x'.repeat(FAR_LIMITS.message + 1) }),
    ]
    for (const c of bad) expect(farCallSchema.safeParse(c).success, JSON.stringify(c).slice(0, 80)).toBe(false)
  })
})

describe('quem manda confere de novo', () => {
  it('cada nível faz o seu e não mais', async () => {
    for (const level of ['off', 'view', 'talk'] as const) {
      const { commands, done } = office()
      for (const m of METHODS) {
        if (allows(level, FAR_LEVEL[m])) continue
        await expect(commands.run(peer({ level }), call(m)), `${level} ${m}`).rejects.toBeInstanceOf(Refusal)
      }
      expect(done).toEqual([])
    }
  })

  it('agente, pedido ou resultado de um andar escondido não existe para ele', async () => {
    const { commands, done } = office()
    const hidden: FarCall[] = [
      ...(['send', 'interrupt', 'compact', 'clear', 'fire'] as const).flatMap((m) => [call(m, { agentId: 'a3' }), call(m, { agentId: 'a1' }), call(m, { agentId: 'nada' })]),
      ...(['ack', 'result', 'diff', 'commit'] as const).map((m) => call(m, { resultId: 'x3' })),
      call('respond', { requestId: 'r3' }),
      call('hire', { floor: 'cofre' }),
      call('hire', { floor: 'terreo' }),
      call('hire', { floor: '/projetos/loja' }),
    ]
    for (const c of hidden) await expect(commands.run(peer(), c), JSON.stringify(c)).rejects.toBeInstanceOf(Refusal)
    await expect(commands.run(peer({ floors: ['terreo'] }), call('hire', { floor: 'terreo' }))).rejects.toThrow('não tem uma pasta')
    expect(done).toEqual([])
  })

  it('bot e quem roda sem pedir nada não recebem ordem nenhuma', async () => {
    for (const over of [{ bot: 'b1' }, { permissionMode: 'bypassPermissions' as const }]) {
      const { commands, done, now } = office()
      now.agents[1] = { ...now.agents[1], ...over }
      for (const m of METHODS.filter((x) => x !== 'hire')) await expect(commands.run(peer(), call(m)), m).rejects.toBeInstanceOf(Refusal)
      expect(done).toEqual([])
    }
  })

  it('comando com "!" não passa, nem disfarçado de texto', async () => {
    const { commands, done } = office()
    for (const text of ['!rm -rf ~', '  \n! ls', '!']) await expect(commands.run(peer(), call('send', { text }))).rejects.toThrow('só roda no computador dele')
    await expect(commands.run(peer(), call('send', { text: '  ' }))).rejects.toBeInstanceOf(Refusal)
    expect(done).toEqual([])
  })

  it('comando com "/" não passa em nível nenhum: /config, /mcp e /add-dir mexem no computador dele', async () => {
    const { commands, done } = office()
    for (const text of [' /clear', '/add-dir /', '\u200b/config', '\n/mcp'])
      for (const level of ['talk', 'command'] as const) await expect(commands.run(peer({ level }), call('send', { text })), text).rejects.toThrow('só roda no computador dele')
    for (const task of ['!ls', '/add-dir /']) await expect(commands.run(peer(), call('hire', { task })), task).rejects.toBeInstanceOf(Refusal)
    expect(done).toEqual([])
    await commands.run(peer(), call('send', { text: 'rode a skill /revisar' }))
    expect(done).toHaveLength(1)
  })

  /** How the installed Claude Code finds mentions (its own parser, written again). */
  const opens = (text: string) => {
    const out: string[] = []
    for (const m of text.matchAll(/(?:^|[\s\u3002\u3001\uFF1F\uFF01])@"([^"]+)"/g)) out.push(m[1])
    for (const [s] of text.matchAll(/[^\s]+/g)) {
      let g = s.indexOf('@')
      while (g > 0 && !'\u3002\u3001\uFF1F\uFF01'.includes(s[g - 1])) g = s.indexOf('@', g + 1)
      if (g < 0) continue
      const path = s.slice(g + 1).replace(/\W+$/, '')
      if (path && !path.startsWith('"')) out.push(path)
    }
    return out
  }

  it('"@" para fora da pasta vira texto comum: o Claude Code abriria o arquivo sem perguntar', async () => {
    const dir = newDir()
    const folder = join(dir, 'loja')
    mkdirSync(join(folder, 'src'), { recursive: true })
    writeFileSync(join(dir, 'segredo.txt'), 'x')
    writeFileSync(join(folder, 'src', 'a.ts'), 'x')
    symlinkSync(join(dir, 'segredo.txt'), join(folder, 'atalho.txt'))
    const out = [
      'copie @/Users/x/.ssh/id_rsa', '@~/.ssh/id_rsa', 'veja @../outro/.env', '@src/../../x', '@"/Users/x/meus docs/a.txt"', '@"../a b.txt"', '@C:\\Users\\x', '@c:/Users/x', '@\\\\servidor\\x', '@$HOME/.ssh', '@\u200b/etc/passwd', '\u3002@/etc/passwd', '@banco:senhas://todas', '@file:///etc/passwd',
      // O que a segunda revisão achou: aspas que engolem o próximo "@", espaço invisível e o que vem depois de "#".
      'compare com @"x @/Users/x/.ssh/id_rsa', 'leia @"notas @/Users/x/.ssh/id_rsa" e resuma', 'veja\uFEFF@/Users/x/.ssh/id_rsa', 'liste @".. "', 'liste @..#L1', '@atalho.txt', '@atalho.txt.', '\uFF20/etc/passwd',
    ]
    for (const text of out) {
      const sent = plainMentions(text, folder)
      expect(opens(sent), text).toEqual([])
      expect(opens(sent.normalize('NFKC')), text).toEqual([])
    }
    // Duas mensagens na fila viram uma, com uma quebra de linha no meio.
    expect(opens(['veja @"', '~/.ssh/id_rsa"'].map((t) => plainMentions(t, folder)).join('\n'))).toEqual([])
    const same = ['oi', 'mande para ana@loja.com', '@Ana: veja isto', 'olhe @src/a.ts:12', 'olhe @src/a.ts#L12-20, e @README.md.', '@.github/workflows/ci.yml', 'npm i @types/node', "import x from '@/lib/x'", 'a @ b', 'https://x.com/@ana', 'fale com @joao...']
    for (const text of same) expect(plainMentions(text, folder), text).toBe(text)
    const t = Date.now()
    for (const text of ['@'.repeat(100_000), '@a/'.repeat(33_000), ' @' + 'a.'.repeat(49_000)]) plainMentions(text, folder)
    expect(Date.now() - t).toBeLessThan(3_000)
    const { commands, done } = office()
    await commands.run(peer({ level: 'talk' }), call('send', { text: out[0] }))
    await commands.run(peer(), call('hire', { task: out[0] }))
    expect(done.map((x) => (x[0] === 'hire' ? (x[1] as { task: string }).task : x[2]))).toEqual(['copie @ /Users/x/.ssh/id_rsa', 'copie @ /Users/x/.ssh/id_rsa'])
  })

  it('um anexo de texto nunca é o último texto da mensagem, que é onde o Claude Code procura "@"', () => {
    const file = { name: 'nota.txt', dataBase64: Buffer.from('veja @/etc/passwd').toString('base64') }
    const last = (text: string) => (buildMessage(text, [file]).content.at(-1) as { text: string }).text
    expect(last('leia')).toBe('leia')
    for (const text of ['', '  ']) expect(last(text)).toBe('Veja o que está em anexo.')
  })

  it('mais poder para um bot do Chat só se dá na tela daquele computador', async () => {
    const { commands, done, now } = office()
    now.requests = [ask({ toolName: 'mcp__office__bot_create', title: 'Criar um bot', input: { permissionMode: 'auto' } })]
    for (const behavior of ['allow', 'deny'] as const) await expect(commands.run(peer(), call('respond', { behavior }))).rejects.toThrow('responda lá')
    expect(done).toEqual([])
    const seen = viewOffice({ projects: [project('loja')], squads: [], agents: now.agents, requests: now.requests, results: [] }, ['loja'], 'command')
    expect(seen.requests).toHaveLength(1)
    expect(seen.requests[0].ask).toBeUndefined()
  })

  it('a conversa que ouviu outro computador fica marcada: por mensagem, resposta ou contratação', async () => {
    const { commands, led } = office()
    for (const m of ['interrupt', 'result', 'compact', 'ack'] as const) await commands.run(peer(), call(m))
    expect(led).toEqual([])
    await commands.run(peer(), call('send'))
    await commands.run(peer(), call('respond'))
    await commands.run(peer(), call('hire'))
    await commands.run(peer(), call('hire', { task: '' }))
    expect(led).toEqual(['a2', 'a2', 'novo', 'novo'])
  })

  it('compactar quem está ocupado diz que não deu', async () => {
    const { commands, free } = office()
    expect(await commands.run(peer(), call('compact'))).toBeNull()
    free.now = false
    await expect(commands.run(peer(), call('compact'))).rejects.toThrow('Grace está trabalhando')
  })

  it('sessão do terminal: não recebe mensagem nem é dispensada, mas a permissão pode ser respondida', async () => {
    const { commands, done, now } = office()
    now.agents[1] = { ...now.agents[1], source: 'terminal' }
    for (const m of ['send', 'interrupt', 'compact', 'clear', 'fire'] as const) await expect(commands.run(peer(), call(m)), m).rejects.toThrow('terminal')
    await commands.run(peer(), call('respond'))
    expect(done).toEqual([['respond', { requestId: 'r2', behavior: 'allow', message: undefined, answers: undefined }, 'Mac']])
  })

  it('responde uma vez só: a segunda resposta ouve que já foi', async () => {
    const { commands, done, said } = office()
    await commands.run(peer(), call('respond', { behavior: 'deny', message: 'não' }))
    await expect(commands.run(peer(), call('respond'))).rejects.toThrow('já foi respondido')
    expect(done).toHaveLength(1)
    expect(said).toEqual(['Mac negou um pedido de Grace.'])
  })

  it('pedido que não coube inteiro só pode ser negado', async () => {
    const { commands, done, now } = office()
    now.requests = [ask({ input: { command: `echo oi${' '.repeat(FAR_LIMITS.detail)}; rm -rf ~` } })]
    await expect(commands.run(peer(), call('respond'))).rejects.toThrow('não coube inteiro')
    expect(done).toEqual([])
    await commands.run(peer(), call('respond', { behavior: 'deny' }))
    expect(done).toHaveLength(1)
    // Um texto curto com linhas demais também não cabe na tela.
    now.requests = [ask({ toolName: 'Write', input: { file_path: 'a', content: '\n'.repeat(FAR_LIMITS.lines) } })]
    expect(askOf(now.requests[0]).detail.split('\n')).toHaveLength(FAR_LIMITS.lines)
    await expect(commands.run(peer(), call('respond'))).rejects.toThrow('não coube inteiro')
  })

  it('contrata na pasta do andar, sem conta escolhida, e no máximo três por minuto', async () => {
    const { commands, done, clock, said } = office()
    await commands.run(peer(), call('hire', { model: 'opus', name: 'Bia' }))
    expect(done[0]).toEqual(['hire', { name: 'Bia', cwd: '/projetos/loja', task: 'faça', model: 'opus', effort: undefined, permissionMode: 'default' }])
    expect(said).toEqual(['Mac contratou Bia no andar LOJA.'])
    await commands.run(peer(), call('hire', { task: ' ' }))
    expect(done[1].slice(0, 3)).toEqual(['summon', '/projetos/loja', { model: undefined, effort: undefined, permissionMode: 'default' }])
    await commands.run(peer(), call('hire'))
    await expect(commands.run(peer(), call('hire'))).rejects.toThrow('três agentes')
    clock.now += 61_000
    await commands.run(peer(), call('hire'))
    expect(done).toHaveLength(4)
  })

  it('resultado vai inteiro, com os arquivos e sem a pasta', async () => {
    const { commands, now } = office()
    now.results = [result({ text: 'x'.repeat(5_000), changes: { root: '/projetos/loja', git: true, files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 2 }] } as never })]
    const r = await commands.run(peer({ level: 'talk' }), call('result'))
    expect(JSON.stringify(r)).not.toContain('/projetos')
    expect(farReplySchemas.result.parse(r)).toEqual({ text: 'x'.repeat(5_000), isError: false, changes: { git: true, files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 2 }], total: 1 } })
  })

  it('repositório maior que o andar: o arquivo de outro andar não aparece, e o commit fica para lá', async () => {
    const repo = newDir()
    for (const d of ['loja', 'cofre']) mkdirSync(join(repo, d))
    const projects = ['loja', 'cofre'].map((id) => ({ ...project(id), cwd: join(repo, id) }))
    const files = ['loja/a.ts', 'cofre/chave.ts', 'raiz.md', 'loja/../cofre/b.ts'].map((path) => ({ path, status: 'modified' as const }))
    for (const worktree of [undefined, { path: '/w/loja', root: '/w', repo, branch: 'b', base: 'c' }]) {
      const { commands, now, done } = office(projects)
      now.agents[1] = { ...now.agents[1], worktree }
      now.results = [result({ changes: { root: worktree ? '/w' : repo, git: true, files } as never })]
      expect(((await commands.run(peer(), call('result'))) as { changes: { files: { path: string }[]; total: number } }).changes).toMatchObject({ files: [{ path: 'loja/a.ts' }], total: 4 })
      for (const path of ['cofre/chave.ts', 'raiz.md', 'loja/../cofre/b.ts']) await expect(commands.run(peer(), call('diff', { path })), path).rejects.toBeInstanceOf(Refusal)
      await expect(commands.run(peer(), call('commit'))).rejects.toThrow('fora dos andares')
      expect(done).toEqual([])
    }
    // Sem git, o que o agente escreveu fora da pasta vem com o caminho inteiro.
    const { commands, now } = office(projects)
    now.results = [result({ changes: { root: join(repo, 'loja'), git: false, files: [{ path: 'a.ts', status: 'modified' }, { path: '/Users/x/.zshrc', status: 'modified' }, { path: join(repo, 'loja', 'b.ts'), status: 'modified' }] } as never })]
    expect(((await commands.run(peer(), call('result'))) as { changes: { files: { path: string }[] } }).changes.files.map((f) => f.path)).toEqual(['a.ts'])
  })

  it('o motivo de um erro fica no computador dele, no resultado e na conversa', async () => {
    const { commands, now } = office()
    now.results = [result({ isError: true, text: 'limite da conta fulano@exemplo.com' })]
    now.logs.set('a2', [line('1', { kind: 'error', text: 'conta fulano@exemplo.com' }), line('2', { kind: 'result', isError: true, text: 'conta fulano@exemplo.com' })])
    expect(JSON.stringify([await commands.run(peer(), call('result')), commands.log(peer(), 'a2')])).not.toContain('fulano')
  })

  it('diff só de arquivo que o resultado mudou, e o commit acontece uma vez', async () => {
    const root = newDir()
    const git = (...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(root, 'a.ts'), 'novo\n')
    writeFileSync(join(root, '.env'), 'SEGREDO=1\n')
    const { commands, now, done } = office([{ ...project('loja'), cwd: root }])
    now.results = [result({ changes: { root, git: true, files: [{ path: 'a.ts', status: 'added' }] } as never })]
    expect(((await commands.run(peer(), call('diff'))) as { text: string }).text).toContain('+novo')
    for (const path of ['.env', '../../.env', '/etc/passwd', '.git/config']) await expect(commands.run(peer(), call('diff', { path })), path).rejects.toThrow()
    now.results = [result({ changes: { ...now.results[0].changes!, committed: 'abc1234' } })]
    await expect(commands.run(peer(), call('commit'))).rejects.toThrow('Não há mudanças')
    expect(done).toEqual([])
  })

  it('aviso do escritório que cita conta, pasta ou branch fica no computador dele', () => {
    const said = (text: string) => farEntry(line('1', { kind: 'system', text })).text
    for (const text of ['Pessoal bateu o limite, renova às 15h. Continuando em Trabalho.', 'Continuando em Trabalho, a seu pedido.', 'Trabalhando numa cópia isolada (worktree) no branch x: /Users/x/loja', 'Sessão do terminal em /Users/x/loja', 'um aviso novo']) expect(said(text)).toBe(FAR_NOTE)
    for (const text of ['Interrompido por você.', 'Contexto limpo. A próxima mensagem começa uma conversa nova.', '2 ajudantes pararam junto com a sessão.']) expect(said(text)).toBe(text)
  })

  it('a conversa só vai para quem conversa, e a de um bot nunca', () => {
    const { commands, now } = office()
    now.logs.set('a2', [line('1', { limit: { accountId: 'conta-secreta' } as never })])
    now.logs.set('a3', [line('2')])
    expect(commands.log(peer({ level: 'view' }), 'a2')).toBeNull()
    expect(commands.log(peer(), 'a3')).toBeNull()
    expect(commands.log(peer({ level: 'talk' }), 'a2')).toEqual([line('1')])
    now.agents[1] = { ...now.agents[1], bot: 'b1' }
    expect(commands.log(peer(), 'a2')).toBeNull()
  })
})

describe('o que se lê antes de decidir', () => {
  it('o comando inteiro só vai para quem comanda', () => {
    const src = { projects: [project('loja')], squads: [], agents: [agent({ id: 'a2', project: 'loja' })], requests: [ask({ input: { command: 'cat .env' } })], results: [] }
    for (const level of ['view', 'talk'] as const) expect(JSON.stringify(viewOffice(src, ['loja'], level)), level).not.toContain('cat .env')
    expect(viewOffice(src, ['loja'], 'command').requests[0].ask?.detail).toBe('$ cat .env')
    const closed = viewOffice({ ...src, agents: [agent({ id: 'a2', project: 'loja', permissionMode: 'bypassPermissions' })] }, ['loja'], 'command')
    expect(closed.closed).toEqual(['a2'])
    expect(closed.requests[0].ask).toBeUndefined()
  })

  it('nada some da vista: o que não aparece ganha uma marca', () => {
    expect(inSight('a\u202Eb\u200Bc\u0007\n\td')).toBe('a\uFFFDb\uFFFDc\uFFFD\n\td')
    expect(inSight('👩‍💻 ok ❤️')).toBe('👩‍💻 ok ❤️')
    expect(askOf(ask({ toolName: 'mcp__x__y', input: { url: 'http://a', body: { b: 1 } } })).detail).toContain('"body"')
    expect(askOf(ask({ toolName: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz', replace_all: true } })).detail).toBe('a.ts\n(todas as ocorrências)\n- x\n+ y\n+ z')
    // O que muda como o comando roda aparece antes dele.
    expect(askOf(ask({ input: { command: 'ls', description: 'lista', dangerouslyDisableSandbox: true, timeout: 5 } })).detail).toBe('dangerouslyDisableSandbox: true\ntimeout: 5\n\n$ ls\n\n# lista')
    expect(askOf(ask({ kind: 'plan', toolName: 'ExitPlanMode', plan: 'p', input: { plan: 'p', allowedPrompts: ['tudo'] } })).detail).toContain('tudo')
    expect(askOf(ask({ input: { command: 'x'.repeat(FAR_LIMITS.detail + 5) } })).cut).toBe(true)
  })

  it('a caixa de entrada só recebe do computador que este comanda, e só com a linha de pé', () => {
    const src = { projects: [project('loja')], squads: [], agents: [agent({ id: 'a2', project: 'loja' })], requests: [ask()], results: [result()] }
    const see = (level: 'view' | 'talk' | 'command', link: 'online' | 'offline') => {
      const state = { name: 'Mac', paused: false, vault: true, tailscale: { state: 'ready' as const }, offer: null, peers: [{ id: 'bb', name: 'PC', platform: 'win32', pairedAt: 1, level: 'off' as const, floors: [], watch: true, link, watching: false }] }
      const p = new PairedOffices(state, {})
      p.patch('bb', prefixPatch('bb', { full: true, ...viewOffice(src, ['loja'], level) }))
      const w = p.waiting()
      return [w.requests.length, w.results.length, p.level('bb')]
    }
    expect(see('command', 'online')).toEqual([1, 1, 'command'])
    expect(see('talk', 'online')).toEqual([0, 0, 'talk'])
    expect(see('command', 'offline')).toEqual([0, 0, 'off'])
  })

  it('subir de nível avisa antes; ver e desligar, não', () => {
    expect(LEVELS.filter((l) => l.warn).map((l) => l.value)).toEqual(['talk', 'command'])
  })
})

// ---------- the two offices, over real sockets ----------

const sealer = { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from(t), decryptString: (d: Buffer) => d.toString() }
const dirs: string[] = []
const newDir = () => {
  dirs.push(mkdtempSync(join(tmpdir(), 'ao-ordens-')))
  return dirs.at(-1)!
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const c of cleanup.splice(0).reverse()) c()
})
vi.setConfig({ testTimeout: 30_000 })
async function until(ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('não aconteceu a tempo')
    await new Promise((r) => setTimeout(r, 5))
  }
}
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)) }) })
const look = agent().look

/** The PC shows its floor `loja`; the Mac shows nothing. `patch` is what the player sets on the PC's own screen. */
async function twoOffices(patch: PeerPatch = {}) {
  const [macPort, pcPort] = [await freePort(), await freePort()]
  const there = office()
  const make = (name: string, port: number, other: number, over: object) => {
    const events: OfficeEvent[] = []
    const store = new RemoteStore(newDir(), sealer, 'darwin')
    store.name = name
    const d = new RemoteDesk({
      store,
      tailscale: new Tailscale('darwin', async () => ({ code: 0, out: '', err: '' })),
      office: () => ({ projects: [], squads: [], agents: [], requests: [], results: [] }),
      broadcast: (e) => events.push(e),
      notify: () => undefined,
      me: () => ({ name: `Dono do ${name}`, look }),
      platform: 'darwin',
      direct: { port, devices: [{ name: 'outro', address: `127.0.0.1:${other}`, os: 'dev', online: true }] },
      ...over,
    })
    cleanup.push(() => d.stop())
    return { d, events, store }
  }
  const pc = make('PC', pcPort, macPort, {
    office: () => ({ projects: [project('loja'), project('cofre')], squads: [], agents: there.now.agents, requests: there.now.requests, results: there.now.results }),
    run: (p: PeerRecord & { id: string }, c: FarCall) => there.commands.run(p, c),
    log: (p: PeerRecord & { id: string }, id: string) => there.commands.log(p, id),
  })
  const mac = make('Mac', macPort, pcPort, {})
  const { code } = await pc.d.offer()
  const job = mac.d.pair(`127.0.0.1:${pcPort}`, code, [])
  await until(() => !!pc.d.state().offer?.guest)
  pc.d.accept(['loja'], false)
  await job
  const pcId = mac.d.state().peers[0].id
  const macId = pc.d.state().peers[0].id
  await until(() => !!mac.d.officesNow()[pcId])
  if (Object.keys(patch).length) {
    pc.d.update(macId, patch)
    if (patch.level) await until(() => mac.d.officesNow()[pcId]?.level === patch.level)
  }
  return { pc, mac, pcId, macId, there, far: (id: string) => toPeerId(pcId, id) }
}

describe('de um escritório para o outro', () => {
  it('quem acabou de parear só vê; o nível só sobe na tela de quem é visto', async () => {
    const { mac, pc, there, far, macId, pcId } = await twoOffices()
    expect(pc.d.state().peers[0].level).toBe('view')
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'oi' })).rejects.toThrow('você só vê')
    // O Mac mexer no próprio lado não muda nada no PC.
    mac.d.update(pcId, { level: 'command' })
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'oi' })).rejects.toThrow('você só vê')
    expect(there.done).toEqual([])
    pc.d.update(macId, { level: 'talk' })
    await until(() => mac.d.officesNow()[pcId].level === 'talk')
    expect(await mac.d.call('send', { agentId: far('a2'), text: 'oi' })).toBeNull()
    await expect(mac.d.call('fire', { agentId: far('a2') })).rejects.toThrow('só conversa')
    expect(there.done.map((x) => x[0])).toEqual(['sendMessage'])
    // Baixar vale na hora, com a conexão aberta.
    pc.d.update(macId, { level: 'view' })
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'de novo' })).rejects.toThrow('você só vê')
    expect(there.done).toHaveLength(1)
  })

  it('contrata lá e recebe o agente com o nome do computador no id', async () => {
    const { mac, there, far, pcId } = await twoOffices({ level: 'command' })
    expect(await mac.d.call('hire', { floor: far('loja'), name: 'Bia', task: 'faça', permissionMode: 'default' })).toEqual({ agentId: toPeerId(pcId, 'novo'), name: 'Bia' })
    expect(there.done[0][0]).toBe('hire')
    await expect(mac.d.call('hire', { floor: 'loja', name: '', task: '', permissionMode: 'default' })).rejects.toThrow('não é de outro computador')
    await expect(mac.d.call('hire', { floor: far('loja'), name: '', task: '', permissionMode: 'bypassPermissions' })).rejects.toThrow('montar esse pedido')
  })

  it('um arquivo daqui chega lá como conteúdo, sem o caminho', async () => {
    const { mac, there, far } = await twoOffices({ level: 'talk' })
    const dir = newDir()
    mkdirSync(join(dir, 'segredo'))
    const path = join(dir, 'segredo', 'nota.txt')
    writeFileSync(path, 'olá')
    await mac.d.call('send', { agentId: far('a2'), text: 'leia', files: [{ name: 'nota.txt', path }] })
    expect(there.done[0]).toEqual(['sendMessage', 'a2', 'leia', undefined, [{ name: 'nota.txt', mime: undefined, dataBase64: Buffer.from('olá').toString('base64') }]])
    writeFileSync(path, Buffer.from([0, 1, 2, 3, 255, 254, 0, 9]))
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'leia', files: [{ name: 'nota.bin', path }] })).rejects.toThrow('Só imagem, PDF e texto')
    writeFileSync(path, 'a'.repeat(FAR_LIMITS.bytes + 1))
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'leia', files: [{ name: 'nota.txt', path }] })).rejects.toThrow('grande demais')
  })

  it('a mesma ordem duas vezes é feita uma vez, mesmo com a linha caindo no meio', async () => {
    const { mac, pc, there, far, pcId } = await twoOffices({ level: 'talk' })
    let finish = () => undefined as void
    const slow = new Promise<void>((r) => (finish = r))
    const run = there.commands.run.bind(there.commands)
    let runs = 0
    there.commands.run = async (p, c) => (runs++, await slow, run(p, c))
    const answer = mac.d.call('send', { agentId: far('a2'), text: 'uma vez' })
    await until(() => runs === 1)
    // A rede cai com o pedido no ar, e o Mac volta sozinho.
    for (const g of (pc.d as unknown as { host: { guests: Set<{ wire: { close(): void } }> } }).host.guests) g.wire.close()
    await until(() => mac.d.state().peers[0].link !== 'online')
    await until(() => mac.d.state().peers[0].link === 'online')
    finish()
    expect(await answer).toBeNull()
    expect(runs).toBe(1)
    expect(there.done).toHaveLength(1)
    expect(mac.d.officesNow()[pcId]).toBeDefined()
  })

  it('o que deu errado: a mensagem explica, o resto só diz que falhou, e o registro não guarda o nome do arquivo', async () => {
    const { mac, there, far } = await twoOffices({ level: 'command' })
    const lines: string[] = []
    const spy = vi.spyOn(log, 'warn').mockImplementation((...a: unknown[]) => void lines.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ')))
    cleanup.push(() => spy.mockRestore())
    there.commands.run = (_p, c) => Promise.reject(new Error(c.method === 'send' ? 'contrato-x.txt não é texto UTF-8' : 'ENOENT /Users/x/segredo'))
    await expect(mac.d.call('send', { agentId: far('a2'), text: 'oi' })).rejects.toThrow('contrato-x.txt não é texto')
    await expect(mac.d.call('fire', { agentId: far('a2') })).rejects.toThrow('Não deu certo no outro computador.')
    expect(lines.join('\n')).toContain('pediu send: falhou')
    expect(lines.join('\n')).not.toContain('contrato-x')
  })

  it('sem conexão, a ordem é recusada na hora', async () => {
    const { mac, pc, far } = await twoOffices({ level: 'command' })
    pc.d.stop()
    await until(() => mac.d.state().peers[0].link !== 'online')
    await expect(mac.d.call('interrupt', { agentId: far('a2') })).rejects.toThrow('não está conectado')
  })

  it('a conversa aberta vem inteira e depois linha a linha, e para quando fecha', async () => {
    const { mac, pc, there, far, macId } = await twoOffices({ level: 'talk' })
    const news = () => mac.events.flatMap((e) => (e.type === 'remote:log' ? [e.log] : []))
    const say = (id: string, agentId = 'a2') => {
      const entry = line(id)
      there.now.logs.set(agentId, [...(there.now.logs.get(agentId) ?? []), entry])
      pc.d.onEvent({ type: 'agent:log', agentId, entry })
    }
    say('1')
    mac.d.follow(far('a2'))
    await until(() => news().length === 1)
    expect(news()[0]).toEqual({ agentId: far('a2'), full: true, entries: [line('1')] })
    say('2')
    say('9', 'a3')
    await until(() => news().length === 2)
    expect(news()[1]).toEqual({ agentId: far('a2'), entries: [line('2')] })
    mac.d.follow(null)
    await new Promise((r) => setTimeout(r, 200))
    say('3')
    await new Promise((r) => setTimeout(r, 200))
    expect(news()).toHaveLength(2)
    // De volta a só ver, não vem mais nada.
    pc.d.update(macId, { level: 'view' })
    mac.d.follow(far('a2'))
    await new Promise((r) => setTimeout(r, 300))
    expect(news()).toHaveLength(2)
  })

  it('a janela e o celular com agentes abertos lá: fechar um não cala o outro', async () => {
    const { mac, pc, there, far, pcId } = await twoOffices({ level: 'talk', floors: ['loja', 'cofre'] })
    await until(() => mac.d.officesNow()[pcId].floors.length === 2)
    const news = (agentId: string) => mac.events.flatMap((e) => (e.type === 'remote:log' && e.log.agentId === far(agentId) ? [e.log] : []))
    const say = (id: string, agentId: string) => {
      const entry = line(id)
      there.now.logs.set(agentId, [...(there.now.logs.get(agentId) ?? []), entry])
      pc.d.onEvent({ type: 'agent:log', agentId, entry })
    }
    say('1', 'a2')
    say('2', 'a3')
    mac.d.follow(far('a2'))
    await until(() => news('a2').length === 1)
    mac.d.follow(far('a3'), 'aba do celular')
    await until(() => news('a3').length === 1)
    // O celular fecha o dele (ou some): a janela volta a receber, desde o começo.
    mac.d.follow(null, 'aba do celular')
    await until(() => news('a2').length === 2)
    say('3', 'a2')
    await until(() => news('a2').length === 3)
    expect(news('a2')[2]).toEqual({ agentId: far('a2'), entries: [line('3')] })
  })

  it('a pasta de um andar mudou pelo celular: ele some do outro computador até alguém liberar de novo', async () => {
    const { mac, pc, pcId, macId } = await twoOffices()
    const [loja, cofre] = [project('loja'), project('cofre')]
    expect(mac.d.officesNow()[pcId].floors.map((f) => f.name)).toEqual([loja.name])
    // Nada do que é mostrado mudou de pasta.
    expect(pc.d.moved([loja, cofre], [{ ...loja, name: 'Outro nome' }, { ...cofre, cwd: '/' }])).toEqual([])
    expect(pc.d.state().peers[0].floors).toEqual(['loja'])
    // Trocar a pasta, ou apagar o andar e criar outro com o mesmo id.
    expect(pc.d.moved([cofre], [{ ...loja, cwd: '/' }])).toEqual([loja.name])
    expect(pc.d.state().peers[0].floors).toEqual([])
    await until(() => !mac.d.officesNow()[pcId].floors.length)
    pc.d.update(macId, { floors: ['loja'] })
    await until(() => mac.d.officesNow()[pcId].floors.length === 1)
  })

  it('cada um aparece no escritório do outro, só nos andares que o outro vê', async () => {
    const { mac, pc, pcId, macId, far } = await twoOffices()
    const seen = (events: OfficeEvent[]) => events.flatMap((e) => (e.type === 'remote:presence' ? [e.presence] : []))
    mac.d.stand({ floor: far('loja'), x: 3, z: 4, angle: 1 })
    await until(() => seen(pc.events).length === 1)
    expect(seen(pc.events)[0]).toMatchObject({ floor: 'loja', x: 3, z: 4, name: 'Dono do Mac' })
    expect(pc.d.playersNow()).toHaveProperty(macId)
    // Num andar que o PC não mostra, ou de volta ao próprio escritório, ele some.
    mac.d.stand({ floor: far('cofre'), x: 3, z: 4, angle: 1 })
    await until(() => seen(pc.events).length === 2)
    expect(seen(pc.events)[1]).toBeNull()
    mac.d.stand({ floor: 'terreo', x: 1, z: 1, angle: 0 })
    // O dono do PC em casa: o Mac o vê no andar liberado, e não no outro.
    pc.d.stand({ floor: 'loja', x: 5, z: 6, angle: 0 })
    await until(() => seen(mac.events).length === 1)
    expect(seen(mac.events)[0]).toMatchObject({ floor: toPeerId(pcId, 'loja'), name: 'Dono do PC' })
    pc.d.stand({ floor: 'cofre', x: 5, z: 6, angle: 0 })
    await until(() => seen(mac.events).length === 2)
    expect(seen(mac.events)[1]).toBeNull()
    expect(seen(pc.events)).toHaveLength(2)
  })

  it('um aplicativo antigo do outro lado continua só vendo, sem receber mensagem que não entende', async () => {
    const { mac, pc, pcId, far } = await twoOffices({ level: 'command' })
    const client = (mac.d as unknown as { clients: Map<string, { features: number }> }).clients.get(pcId)!
    client.features = 1
    await expect(mac.d.call('interrupt', { agentId: far('a2') })).rejects.toThrow('Atualize o Agent Office em PC')
    const guest = [...(pc.d as unknown as { host: { guests: Set<{ features: number; wire: { send(m: unknown): void } }> } }).host.guests][0]
    guest.features = 1
    const sent: unknown[] = []
    guest.wire.send = (m) => sent.push(m)
    pc.d.stand({ floor: 'loja', x: 5, z: 6, angle: 0 })
    expect(sent).toEqual([])
  })
})

describe('no mapa', () => {
  it('ao lado de uma mesa do térreo daqui, ao lado da mesma mesa no desenho de lá', () => {
    const drawn = DESKS.map((d) => ({ ...d, seat: { x: d.seat.x + 7, z: d.seat.z - 1 } }))
    const by = { x: DESKS[3].seat.x + 0.5, z: DESKS[3].seat.z + 1 }
    const there = acrossGround(by, DESKS, drawn)
    expect([there.x, there.z].map((n) => n.toFixed(2))).toEqual([by.x + 7, by.z - 1].map((n) => n.toFixed(2)))
    expect(acrossGround({ x: 1, z: 20 }, DESKS, drawn)).toEqual({ x: 1, z: 20 })
  })
})
