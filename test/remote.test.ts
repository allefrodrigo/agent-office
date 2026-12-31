import { describe, expect, it } from 'vitest'
import type { AgentResult, AgentSummary, PermissionRequest, ProjectFloor } from '@shared/types'
import { applyPatch, cleanCode, diffOffice, emptyOffice, FAR_ERROR, farActivity, farBubble, formatCode, fromPeerId, isPeerId, overcrowded, prefixPatch, REMOTE_LIMITS, toPeerId, validCode, viewOffice, type OfficeSource } from '@shared/remote'
import { PairedOffices } from '@shared/remote-view'
import { describeTool } from '@shared/describe'
import { saneLogo } from '../src/main/remote/logo'
import { nameSchema, patchSchema } from '../src/main/remote/schema'
import { countdown, farFloorLabel, tailscaleLine, watchersLine } from '../src/renderer/src/ui/computers/text'

// Escritórios pareados: the pure part (docs/prd/escritorios-pareados.md).

const look = { skin: '#f0c8a0', hair: '#3a2a20', hairStyle: 1, shirt: '#4a6fa5', pants: '#2d3142', shoes: '#1b1d2b' }
export const agent = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  id: 'a1',
  name: 'Ada',
  source: 'office',
  cwd: '/Users/fulano/segredo',
  permissionMode: 'default',
  status: 'working',
  activity: 'Lendo app.ts',
  desk: 0,
  look,
  costUsd: 3.5,
  spentUsd: 4,
  createdAt: 1,
  sessionId: 'sessao-secreta',
  account: 'conta-secreta',
  accounts: ['conta-secreta'],
  git: { branch: 'feat/segredo' },
  worktree: { path: '/w', root: '/w', repo: '/r', branch: 'agent/x', base: 'abc' },
  ...over,
})
const project = (id: string, over: Partial<ProjectFloor> = {}): ProjectFloor => ({ id, name: id.toUpperCase(), cwd: `/Users/fulano/${id}`, accounts: ['conta-secreta'], studioDir: '/Users/fulano/estudio', ...over })
const request = (id: string, agentId: string): PermissionRequest => ({ id, agentId, kind: 'tool', toolName: 'Bash', title: 'Rodar um comando', detail: 'cat /Users/fulano/.env', input: { command: 'cat /Users/fulano/.env' }, canAlwaysAllow: true, createdAt: 5 })
const result = (id: string, agentId: string, text = 'Pronto'): AgentResult => ({ id, agentId, text, isError: false, costUsd: 1, durationMs: 1, turns: 1, createdAt: 6 })

export const source = (over: Partial<OfficeSource> = {}): OfficeSource => ({
  projects: [project('loja', { brandColor: '#ff0000' }), project('cofre')],
  squads: [{ code: 's', name: 'Squad', icon: '🧩', description: 'prompt interno', cwd: '/Users/fulano/loja', members: [], steps: [] }],
  agents: [agent(), agent({ id: 'a2', name: 'Grace', project: 'loja' }), agent({ id: 'a3', name: 'Hedy', project: 'cofre' })],
  requests: [request('r2', 'a2'), request('r3', 'a3')],
  results: [result('x2', 'a2'), result('x3', 'a3')],
  ...over,
})

describe('ids com o computador', () => {
  it('vai e volta, mesmo com dois-pontos no id', () => {
    const id = toPeerId('0a1b', 'inline:a:b')
    expect(id).toBe('peer:0a1b:inline:a:b')
    expect(fromPeerId(id)).toEqual({ peer: '0a1b', id: 'inline:a:b' })
    expect(isPeerId(id)).toBe(true)
    expect(isPeerId('a1')).toBe(false)
    expect(isPeerId(undefined)).toBe(false)
  })
})

describe('código de pareamento', () => {
  it('aceita como a pessoa digita e recusa o resto', () => {
    expect(cleanCode(' k7qm-29xf 3htb ')).toBe('K7QM29XF3HTB')
    expect(validCode('K7QM29XF3HTB')).toBe(true)
    expect(formatCode('K7QM29XF3HTB')).toBe('K7QM-29XF-3HTB')
    expect(validCode('K7QM29XF3HT')).toBe(false)
    expect(validCode('K7QM29XF3HT0')).toBe(false)
  })
})

describe('o que o anfitrião deixa sair', () => {
  it('só os andares liberados, com os agentes, pedidos e resultados deles', () => {
    const v = viewOffice(source(), ['loja'])
    expect(v.floors.map((f) => f.id)).toEqual(['loja'])
    expect(v.agents.map((a) => a.id)).toEqual(['a2'])
    expect(v.requests.map((r) => r.id)).toEqual(['r2'])
    expect(v.results.map((r) => r.id)).toEqual(['x2'])
    expect(v.squads.map((s) => s.cwd)).toEqual(['loja'])
  })

  it('sem andar liberado, nada sai; o térreo só sai se for escolhido', () => {
    expect(viewOffice(source(), [])).toEqual(emptyOffice())
    const v = viewOffice(source(), ['terreo'])
    expect(v.agents.map((a) => a.id)).toEqual(['a1'])
    expect(v.floors).toEqual([{ id: 'terreo', name: 'Térreo' }])
  })

  it('pasta, sessão, conta, branch, custo, comando e prompt ficam em casa', () => {
    const sent = JSON.stringify(viewOffice(source(), ['terreo', 'loja', 'cofre']))
    for (const s of ['/Users', 'segredo', 'secreta', 'estudio', '.env', 'prompt interno', '3.5']) expect(sent).not.toContain(s)
  })

  it('comando, busca, endereço e conta não escapam pelo balão nem pelo erro', () => {
    const lines = [
      describeTool('Bash', { command: 'export TOKEN=abc123 && deploy' }),
      describeTool('Grep', { pattern: 'senha=abc123' }),
      describeTool('Glob', { pattern: '/Users/fulano/abc123/**' }),
      describeTool('WebFetch', { url: 'https://site.com/?token=abc123' }),
      describeTool('WebSearch', { query: 'cliente abc123' }),
      'Trocando para conta-secreta',
      'Lendo /Users/fulano/abc123',
      'Uma frase nova com abc123',
      describeTool('Task', { description: 'usar a senha abc123' }),
    ]
    const src = source({
      agents: lines.map((activity, i) => agent({ id: `a${i}`, project: 'loja', activity, subagents: [{ id: 's', description: 'd', startedAt: 1, background: false, activity }] })),
      results: [{ ...result('x', 'a1', 'Parei: gastei US$ 4,20 em /Users/fulano/abc123 com a conta-secreta'), isError: true }],
    })
    const v = viewOffice(src, ['loja'])
    const sent = JSON.stringify(v)
    for (const s of ['abc123', '/Users', 'secreta', 'US$', 'site.com']) expect(sent).not.toContain(s)
    expect(v.agents.map((a) => a.activity)).toEqual(['Rodando um comando', 'Buscando no código', 'Procurando arquivos', 'Lendo uma página', 'Pesquisando na web', 'Trocando de conta', 'Trabalhando', 'Trabalhando', 'Delegando uma tarefa'])
    expect(v.results[0].text).toBe(FAR_ERROR)
  })

  it('o que não conta nada de ninguém continua como no balão de lá', () => {
    for (const s of ['Pensando…', 'Aguardando instruções', 'Lendo app.ts', 'Editando Relatório final.md', 'Usando skill revisar', 'Usando Monitor', 'office: tickets_list']) expect(farActivity(s)).toBe(s)
  })

  it('ajudantes demais no escritório: os primeiros vão, e nenhum agente fica de fora', () => {
    const subagents = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, description: 'd', startedAt: 1, background: false }))
    const v = viewOffice(source({ agents: Array.from({ length: 50 }, (_, i) => agent({ id: `a${i}`, project: 'loja', subagents })) }), ['loja'])
    expect(v.agents).toHaveLength(50)
    expect(v.agents.reduce((n, x) => n + (x.subagents?.length ?? 0), 0)).toBe(REMOTE_LIMITS.helpers)
    expect(overcrowded(v)).toBe(false)
    expect(overcrowded({ ...v, agents: [...v.agents, { ...v.agents[0], id: 'mais' }] })).toBe(true)
  })

  it('logos demais: o andar vai sem a imagem, nunca sem o andar', () => {
    const logo = `data:image/png;base64,${'A'.repeat(390_000)}`
    const projects = Array.from({ length: 20 }, (_, i) => project(`p${i}`, { logo }))
    const { floors } = viewOffice(source({ projects }), projects.map((p) => p.id))
    expect(floors).toHaveLength(20)
    expect(floors.filter((f) => f.logo)).toHaveLength(15)
  })

  // Um campo novo no agente não vira remoto por acidente: crescer aqui exige pensar.
  it('trava a lista de campos do agente que saem', () => {
    const full = agent({ project: 'loja', model: 'opus', effort: 'high', role: 'orchestrator', squad: 's', bot: 'b', context: { used: 1, max: 2, percent: 50 }, lastTurnAt: 1, sessionTokens: 200_000, squadStep: { current: 1, total: 2, label: 'x', status: 'running' }, subagents: [{ id: 's1', description: 'd', startedAt: 1, background: false, toolUseId: 't', summary: 's' }] })
    const [a] = viewOffice(source({ agents: [full] }), ['loja']).agents
    expect(Object.keys(a).sort()).toEqual(['activity', 'context', 'costUsd', 'createdAt', 'cwd', 'desk', 'effort', 'id', 'look', 'model', 'name', 'permissionMode', 'project', 'role', 'source', 'squad', 'squadStep', 'status', 'subagents'])
    expect(Object.keys(a.subagents![0]).sort()).toEqual(['background', 'description', 'id', 'startedAt'])
  })

  it('o que sai sempre passa pelo contrato do outro lado, mesmo com textos enormes', () => {
    const big = 'x'.repeat(50_000)
    const src = source({
      agents: [agent({ project: 'loja', name: big, activity: big, subagents: Array.from({ length: 90 }, (_, i) => ({ id: `s${i}`, description: big, startedAt: 1, background: false, activity: big })) })],
      squads: [{ code: big, name: big, icon: '👩‍👩‍👧‍👦👩‍👩‍👧‍👦👩‍👩‍👧‍👦👩‍👩‍👧‍👦', description: big, cwd: '/Users/fulano/loja', members: Array.from({ length: 200 }, () => ({ id: big, name: big, icon: big, title: big, execution: 'subagent' as const, sector: big })), steps: Array.from({ length: 300 }, () => ({ id: big, name: big, type: 'agent' as const, agent: big })) }],
      requests: Array.from({ length: 300 }, (_, i) => ({ ...request(`r${i}`, 'a1'), title: big })),
      results: Array.from({ length: 300 }, (_, i) => result(`x${i}`, 'a1', big)),
    })
    const patch = diffOffice(null, viewOffice(src, ['loja']))
    expect(patchSchema.safeParse(patch).error?.issues ?? []).toEqual([])
  })
})

describe('mudanças entre os dois', () => {
  const all = ['terreo', 'loja', 'cofre']

  it('aplicar a diferença dá o mesmo escritório', () => {
    const a = viewOffice(source(), all)
    const b = viewOffice(source({ agents: [agent({ status: 'idle' }), agent({ id: 'a4', project: 'cofre' })], requests: [], projects: [project('cofre'), project('loja')] }), all)
    const patch = diffOffice(a, b)!
    expect(patch.gone).toEqual(['a2', 'a3'])
    expect(applyPatch(a, patch)).toEqual(b)
    expect(applyPatch(emptyOffice(), diffOffice(null, b)!)).toEqual(b)
    expect(diffOffice(b, b)).toBeNull()
  })

  it('só o que mudou viaja', () => {
    const a = viewOffice(source(), all)
    const b = viewOffice(source({ agents: [agent({ activity: 'Rodando testes' }), ...source().agents.slice(1)] }), all)
    const patch = diffOffice(a, b)!
    expect(Object.keys(patch)).toEqual(['agents'])
    expect(patch.agents!.map((x) => x.id)).toEqual(['a1'])
  })

  it('uma conexão nova esquece o que havia antes', () => {
    const old = viewOffice(source(), all)
    expect(applyPatch(old, { full: true, ...emptyOffice() })).toEqual(emptyOffice())
  })

  it('agente e squad de um andar que não existe ficam de fora', () => {
    const v = viewOffice(source(), all)
    const lost = applyPatch(emptyOffice(), { full: true, ...v, floors: v.floors.filter((f) => f.id === 'terreo') })
    expect(lost.agents.map((a) => a.id)).toEqual(['a1'])
    expect(lost.squads).toEqual([])
  })

  it('o prefixo entra em todo id e não perde campo', () => {
    const v = viewOffice(source({ agents: [agent({ project: 'loja', subagents: [{ id: 's1', description: 'd', startedAt: 1, background: false }] })], requests: [request('r1', 'a1')], results: [result('x1', 'a1')] }), all)
    const p = prefixPatch('0a1b', { ...diffOffice(null, v)!, gone: ['z'] })
    const text = JSON.stringify(p)
    expect(JSON.parse(text.replaceAll('peer:0a1b:', ''))).toEqual(JSON.parse(JSON.stringify({ ...diffOffice(null, v)!, gone: ['z'] })))
    expect(p.agents![0]).toMatchObject({ id: 'peer:0a1b:a1', project: 'peer:0a1b:loja', cwd: 'peer:0a1b:loja' })
    expect(p.agents![0].subagents![0].id).toBe('peer:0a1b:s1')
    expect(p.requests![0]).toMatchObject({ id: 'peer:0a1b:r1', agentId: 'peer:0a1b:a1' })
    expect(p.squads![0].cwd).toBe('peer:0a1b:loja')
    expect(p.gone).toEqual(['peer:0a1b:z'])
  })
})

describe('o que chega do outro computador', () => {
  const png = (w: number, h: number) => {
    const b = Buffer.alloc(33)
    b.write('\x89PNG\r\n\x1a\n', 0, 'latin1')
    b.writeUInt32BE(13, 8)
    b.write('IHDR', 12, 'latin1')
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    return b
  }
  const url = (b: Buffer, type = 'png') => `data:image/${type};base64,${b.toString('base64')}`

  it('só abre PNG, que é o que o app grava: um JPEG forjado mostra um tamanho aqui e outro ao navegador', () => {
    // FF 01 não tem tamanho: quem lê um ali pula o quadro de verdade.
    const forged = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0x01, 0xff, 0xc0, 0, 11, 8, 0x4e, 0x20, 0x4e, 0x20, 3]), png(64, 64)])
    for (const type of ['jpeg', 'webp', 'png']) expect(saneLogo(url(forged, type))).toBe(false)
    expect(saneLogo(url(png(64, 64), 'jpeg'))).toBe(false)
    expect(saneLogo(url(png(64, 64).subarray(0, 20)))).toBe(false)
    expect(saneLogo('data:image/png;base64,')).toBe(false)
  })

  it('imagem que se abre em gigabytes não chega à tela; o andar chega', () => {
    expect([saneLogo(url(png(1024, 1024))), saneLogo(url(png(30_000, 30_000))), saneLogo(url(png(0, 9)))]).toEqual([true, false, false])
    const p = patchSchema.parse({ floors: [{ id: 'a', name: 'A', logo: url(png(30_000, 30_000)) }, { id: 'b', name: 'B', logo: url(png(64, 64)) }] })
    expect(p.floors!.map((f) => !!f.logo)).toEqual([false, true])
  })

  it('nome precisa de uma letra ou número que se veja', () => {
    for (const bad of ['', '   ', '\u3164', '\u2800', '\u115f\u1160', '\u200b\u202e', '...']) expect(nameSchema.safeParse(bad).success).toBe(false)
    expect(nameSchema.parse(' Mac\u202e do\u3164 Zé\n2 ')).toBe('Mac do Zé 2')
  })

  it('texto que vira a leitura ou some com a linha sai limpo, e o emoji fica inteiro', () => {
    const v = viewOffice(source({ agents: [agent({ name: 'Ada\u202egnp.exe', activity: 'Pensando…' })], results: [result('x', 'a1', 'um\n\tdois\u0007\u2066 👩‍💻')] }), ['terreo'])
    const p = patchSchema.parse(diffOffice(null, v))
    expect(p.agents![0].name).toBe('Ada gnp.exe')
    expect(p.results![0].text).toBe('um\n\tdois 👩‍💻')
    expect(patchSchema.parse({ floors: [{ id: 'a', name: '\u202e' }] }).floors![0].name).toBe('Andar')
  })
})

describe('o que a tela diz', () => {
  it('balão de quem trabalha em outro computador', () => {
    const none = { requests: [], results: [] }
    const req = { id: 'r', agentId: 'a', kind: 'tool' as const, title: 't', createdAt: 1 }
    const res = { id: 'x', agentId: 'a', text: 't', isError: false, createdAt: 1 }
    const working = { status: 'working' as const, activity: 'Lendo app.ts' }
    expect(farBubble(working, none)).toEqual(['Lendo app.ts', 'work'])
    expect(farBubble(working, { requests: [req], results: [res] })).toEqual(['! Espera resposta lá', 'wait'])
    expect(farBubble(working, { requests: [{ ...req, kind: 'question' }], results: [] })).toEqual(['? Tem uma pergunta lá', 'wait'])
    expect(farBubble({ status: 'waiting', activity: '' }, none)[1]).toBe('wait')
    expect(farBubble({ status: 'done', activity: '' }, { requests: [], results: [res] })).toEqual(['✓ Terminou', 'done'])
    expect(farBubble({ status: 'done', activity: '' }, { requests: [], results: [{ ...res, isError: true }] })).toEqual(['✗ Deu problema', 'error'])
    expect(farBubble({ status: 'idle', activity: 'x' }, none)).toEqual([null, 'work'])
    expect(farBubble({ status: 'working', activity: '' }, none)).toEqual(['Trabalhando', 'work'])
  })

  it('quem está vendo, tempo do código e número do andar', () => {
    expect(watchersLine([{ name: 'Mac', watching: false, level: 'command' }])).toBeNull()
    expect(watchersLine([{ name: 'Mac', watching: true, level: 'view' }])).toBe('Mac está vendo este escritório')
    expect(watchersLine([{ name: 'Mac', watching: true, level: 'command' }])).toBe('Mac está vendo este escritório e pode comandar')
    expect(watchersLine(['A', 'B', 'C'].map((name) => ({ name, watching: true, level: 'view' as const })))).toBe('A, B e C estão vendo este escritório')
    expect(watchersLine([{ name: 'A', watching: true, level: 'view' }, { name: 'B', watching: true, level: 'command' }])).toBe('A e B estão vendo este escritório. B pode comandar')
    expect(countdown(65_000, 0)).toBe('1:05')
    expect(countdown(0, 5)).toBe('0:00')
    const ids = ['peer:a:terreo', 'peer:a:x', 'peer:a:y']
    expect(ids.map((id) => farFloorLabel(id, ids))).toEqual(['T', '1', '2'])
  })

  it('todo estado do Tailscale diz o que fazer', () => {
    for (const state of ['missing', 'login', 'stopped', 'ready', 'unknown'] as const) expect(tailscaleLine({ state }).text).toMatch(/Tailscale/)
    expect(tailscaleLine({ state: 'ready', error: 'Porta ocupada.' })).toEqual({ dot: 'error', text: 'Porta ocupada.' })
  })
})

describe('o escritório do outro na tela', () => {
  const peer = { id: '0a1b', name: 'PC', platform: 'win32', pairedAt: 1, level: 'off' as const, floors: [], watch: true, link: 'online' as const, watching: false }
  const remote = { name: 'Mac', paused: false, vault: true, tailscale: { state: 'ready' as const }, peers: [peer], offer: null }
  const all = diffOffice(null, viewOffice(source(), ['terreo', 'loja', 'cofre']))!
  const mine = [project('blog')]
  const far = (id: string) => `peer:${peer.id}:${id}`

  it('os andares entram depois dos daqui, com nome e cor do computador', () => {
    const p = new PairedOffices(remote, {})
    p.patch(peer.id, prefixPatch(peer.id, all))
    expect(p.floors(mine).map((f) => [f.name, f.peer?.name])).toEqual([['BLOG', undefined], ['Térreo', 'PC'], ['LOJA', 'PC'], ['COFRE', 'PC']])
    // Nenhum id de lá é igual a um id daqui: o a1 dos dois não se confunde.
    expect([...p.agents()].map((a) => a.id)).toEqual([far('a1'), far('a2'), far('a3')])
    expect(p.person('a1')).toBeUndefined()
    expect(p.person(far('a2'))).toMatchObject({ cwd: far('loja'), project: far('loja') })
    expect(p.items(far('a2'))).toMatchObject({ requests: [{ id: far('r2') }], results: [{ id: far('x2') }] })
    expect(p.items('a2')).toEqual({ requests: [], results: [] })
    expect(p.squads().map((s) => s.cwd)).toEqual([far('loja')])
  })

  it('some inteiro quando o computador sai, e os andares daqui ficam', () => {
    const p = new PairedOffices(remote, {})
    p.patch(peer.id, prefixPatch(peer.id, all))
    p.patch(peer.id, null)
    expect(p.floors(mine)).toEqual(mine)
    expect([...p.agents()]).toEqual([])
    expect(p.items(far('a2'))).toEqual({ requests: [], results: [] })
  })

  it('andar renomeado e conexão caída aparecem na hora', () => {
    const p = new PairedOffices(remote, { [peer.id]: applyPatch(emptyOffice(), prefixPatch(peer.id, all)) })
    expect(p.floors(mine)[0].name).toBe('BLOG')
    expect(p.floors([{ ...mine[0], name: 'Novo' }])[0].name).toBe('Novo')
    expect(p.floors(mine)[1].peer!.online).toBe(true)
    p.remote = { ...remote, peers: [{ ...peer, link: 'offline' }] }
    expect(p.floors(mine)[1].peer!.online).toBe(false)
    // Desfeito o pareamento, nada dele fica no elevador, mesmo antes do aviso de saída.
    p.remote = { ...remote, peers: [] }
    expect(p.floors(mine)).toEqual(mine)
    expect([...p.agents()]).toEqual([])
  })
})
