import type { AgentSummary, LogEntry, PermissionRequest, AgentResult, ProjectFloor, RemoteAsk, RemoteFloor, RemoteLevel, RemoteOffice, RemotePatch, RemoteRequest, RemoteResult, SquadInfo, SquadProgress, SubagentInfo } from './types'
import { GROUND_FLOOR_ID } from './meeting-map'
import { projectFor } from './projects'
import { allows, FAR_LIMITS } from './remote-calls'

// Escritórios pareados, the pure part: ids, what the host lets out, and the patches between the two.

export const REMOTE_LIMITS = {
  name: 40,
  floors: 61,
  squads: 60,
  agents: 200,
  items: 100,
  subagents: 40,
  /** Helpers of the whole office: each one is a character on the floor. */
  helpers: 400,
  activity: 200,
  title: 200,
  /** A result travels as a summary; the whole text stays on its computer. */
  result: 4_000,
  id: 120,
  /** All the logos of an office together, in characters; a floor past it goes without one. */
  logos: 6_000_000,
} as const

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

// ---------- ids ----------

const PEER_ID = /^peer:([a-z0-9]{1,32}):(.+)$/s

/** Everything that comes from another computer carries its name: `peer:<computer>:<id>`. */
export const toPeerId = (peer: string, id: string): string => `peer:${peer}:${id}`

export function fromPeerId(id: string): { peer: string; id: string } | null {
  const m = PEER_ID.exec(id)
  return m ? { peer: m[1], id: m[2] } : null
}

export const isPeerId = (id: string | undefined): boolean => !!id && PEER_ID.test(id)

// ---------- the pairing code ----------

/** No 0/O or 1/I: the code is read on one screen and typed on another. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const CODE_LENGTH = 12

/** What was typed, as the code: capitals, no dashes or spaces. */
export const cleanCode = (typed: string): string => typed.toUpperCase().replace(/[\s-]+/g, '')

export const validCode = (code: string): boolean => code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c))

/** K7QM-29XF-3HTB */
export const formatCode = (code: string): string => code.match(/.{1,4}/g)?.join('-') ?? ''

// ---------- what the host lets out ----------

/** What the projection reads from the office. */
export interface OfficeSource {
  projects: ProjectFloor[]
  squads: SquadInfo[]
  agents: AgentSummary[]
  requests: PermissionRequest[]
  results: AgentResult[]
}

/** Every floor of an office by id, the ground floor first: what a paired computer may be shown. */
export function shareableFloors(projects: Pick<ProjectFloor, 'id' | 'name'>[]): { id: string; name: string }[] {
  return [{ id: GROUND_FLOOR_ID, name: 'Térreo' }, ...projects.map((p) => ({ id: p.id, name: p.name }))]
}

/** Activity lines the app writes by itself, with nothing of the player's in them. */
const PLAIN = new Set([
  'Aguardando instruções',
  'Apresentando o plano',
  'Chegando ao escritório',
  'Chegando do terminal',
  'Ciclo concluído',
  'Com um plano para você',
  'Com uma pergunta',
  'Com uma pergunta para você',
  'Deu problema',
  'Esperando no terminal',
  'Lendo a tarefa',
  'Lendo o pipeline',
  'Lendo seu pedido',
  'Lendo suas instruções',
  'Memória limpa, esperando instruções',
  'Memória organizada, esperando instruções',
  'Não conseguiu compactar',
  'Organizando a memória',
  'Organizando tarefas',
  'Parou com um erro (veja no Chat)',
  'Pensando…',
  'Precisa da sua permissão',
  'Respondeu no Chat',
  'Sessão encerrada',
  'Subindo para a Diretoria',
  'Trazendo o resultado',
  'Voltando ao trabalho',
])

/** What an activity line becomes when it could carry a command, a search, a page or an account. */
const VERBS: [RegExp, string][] = [
  [/^Rodando /, 'Rodando um comando'],
  [/^Buscando /, 'Buscando no código'],
  [/^Procurando /, 'Procurando arquivos'],
  [/^Pesquisando /, 'Pesquisando na web'],
  [/^Trocando para /, 'Trocando de conta'],
  [/^Delegando: /, 'Delegando uma tarefa'],
  [/^Lendo \S+:\/\//, 'Lendo uma página'],
]

/** Lines that go as they are: a file's name (never its path), a tool, a skill, a squad's member. */
const OPEN = [/^(Lendo|Editando|Escrevendo) [^\\/:?]+$/, /^Usando (skill )?[\w.:-]+$/, /^[\w-]+: [\w-]+$/, /^Chamando /]

/**
 * The activity line another computer gets. A command may hold a password, and a page's
 * address a token, so only the verb goes. A line nobody listed here says nothing.
 */
export function farActivity(line: string): string {
  if (PLAIN.has(line)) return line
  const verb = VERBS.find(([re]) => re.test(line))
  if (verb) return verb[1]
  return OPEN.some((re) => re.test(line)) ? clip(line, REMOTE_LIMITS.activity) : 'Trabalhando'
}

/** An error's text can hold a folder, an account or what was spent; the whole of it stays home. */
export const FAR_ERROR = 'Parou com um problema. O motivo está no computador dele.'

function viewSubagent(s: SubagentInfo): SubagentInfo {
  return {
    id: s.id,
    description: clip(s.description, 80),
    startedAt: s.startedAt,
    background: s.background,
    ...(s.member ? { member: s.member } : {}),
    ...(s.activity ? { activity: farActivity(s.activity) } : {}),
    ...(s.lastTool ? { lastTool: clip(s.lastTool, 60) } : {}),
  }
}

function viewStep(p: SquadProgress): SquadProgress {
  return { current: p.current, total: p.total, label: clip(p.label, 200), status: clip(p.status, 40), ...(p.type ? { type: p.type } : {}), ...(p.agent ? { agent: clip(p.agent, 80) } : {}) }
}

/**
 * An agent without folder, session, account, branch, command or cost. Fields are picked one by one, so
 * a new field of AgentSummary stays home until someone adds it here.
 */
function viewAgent(a: AgentSummary, floor: string, helpers: number): AgentSummary {
  const subs = (a.subagents ?? []).slice(0, Math.min(helpers, REMOTE_LIMITS.subagents))
  return {
    id: a.id,
    name: clip(a.name, 60),
    source: a.source,
    cwd: floor,
    project: floor,
    permissionMode: a.permissionMode,
    status: a.status,
    activity: farActivity(a.activity),
    desk: a.desk,
    look: a.look,
    costUsd: 0,
    createdAt: a.createdAt,
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { effort: a.effort } : {}),
    ...(a.context ? { context: a.context } : {}),
    ...(a.role ? { role: a.role } : {}),
    ...(a.squad ? { squad: a.squad } : {}),
    ...(a.squadStep ? { squadStep: viewStep(a.squadStep) } : {}),
    ...(subs.length ? { subagents: subs.map(viewSubagent) } : {}),
  }
}

function viewSquad(s: SquadInfo, floor: string): SquadInfo {
  return {
    code: clip(s.code, 80),
    name: clip(s.name, 120),
    icon: s.icon.slice(0, 40),
    description: '',
    cwd: floor,
    members: s.members.slice(0, 100).map((m) => ({ id: clip(m.id, 80), name: clip(m.name, 80), icon: m.icon.slice(0, 40), title: clip(m.title, 200), execution: m.execution, sector: clip(m.sector, 80) })),
    steps: s.steps.slice(0, 200).map((x) => ({ id: clip(x.id, 80), name: clip(x.name, 200), type: x.type, ...(x.agent ? { agent: clip(x.agent, 80) } : {}) })),
  }
}

/** Takes no orders from afar: a bot answers to the Chat, and nobody watches whoever runs without asking. */
export const isClosed = (a: Pick<AgentSummary, 'bot' | 'permissionMode'>): boolean => !!a.bot || a.permissionMode === 'bypassPermissions'

/** The office's own questions, such as a bot of the Chat asking for more power: that is a setting of the computer it is on, so the answer is given there. */
export const isHomeAsk = (r: Pick<PermissionRequest, 'toolName'>): boolean => r.toolName.startsWith('mcp__office__')

/** What shows nothing or flips the direction of the text. The joiner and the variation selector stay inside an emoji. */
const HIDDEN = /(?!(?<=[\p{Extended_Pictographic}#*\d])\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu

/** Text someone decides on: what would not show becomes a mark, so nothing hides from who reads it afar. */
export const inSight = (text: string): string => text.replace(/\r\n/g, '\n').replace(HIDDEN, (c) => (c === '\n' || c === '\t' ? c : '\uFFFD'))

const signed = (sign: string, text: unknown) => String(text ?? '').split('\n').map((l) => `${sign} ${l}`)

/** Fields a preview does not draw, spelled out: "run outside the sandbox" must not go unseen. */
function others(input: Record<string, unknown>, drawn: string[]): string[] {
  const rest = Object.entries(input).filter(([k, v]) => !drawn.includes(k) && v !== undefined)
  return rest.length ? ['', ...rest.map(([k, v]) => `${k}: ${JSON.stringify(v, null, 2)}`)] : []
}

/** The whole of what a tool call would do, as text: the card afar has no other way to show it. */
function askDetail(r: PermissionRequest): string {
  const { command, description, file_path, old_string, new_string, content, replace_all } = r.input
  // The fields nobody drew come first, where a long command does not push them out of sight.
  if (r.toolName === 'Bash' && typeof command === 'string') {
    const rest = others(r.input, ['command', 'description']).slice(1)
    return [...(rest.length ? [...rest, ''] : []), `$ ${command}`, ...(description ? ['', `# ${String(description)}`] : [])].join('\n')
  }
  if (r.toolName === 'Edit' && typeof old_string === 'string')
    return [String(file_path ?? ''), ...(replace_all ? ['(todas as ocorrências)'] : []), ...signed('-', old_string), ...signed('+', new_string), ...others(r.input, ['file_path', 'old_string', 'new_string', 'replace_all'])].join('\n')
  if (r.toolName === 'Write' && typeof content === 'string') return [String(file_path ?? ''), ...signed('+', content), ...others(r.input, ['file_path', 'content'])].join('\n')
  // Any other tool: every field it was called with.
  return Object.keys(r.input ?? {}).length ? JSON.stringify(r.input, null, 2) : r.detail
}

/** What a request asks, whole or marked as cut. */
export function askOf(r: PermissionRequest): RemoteAsk {
  const L = FAR_LIMITS
  let cut = false
  const fit = (text: string, max: number) => {
    const lines = text.split('\n')
    const tall = lines.length > L.lines
    if (tall || text.length > max) cut = true
    return inSight(clip(tall ? lines.slice(0, L.lines).join('\n') : text, max))
  }
  const ask: RemoteAsk = { toolName: clip(r.toolName, 200), detail: r.kind === 'tool' ? fit(askDetail(r), L.detail) : '' }
  if (r.kind === 'plan') {
    ask.plan = fit(r.plan ?? '', L.plan)
    // What else a yes would grant.
    const rest = others(r.input, ['plan']).slice(1)
    if (rest.length) ask.detail = fit(rest.join('\n'), L.detail)
  }
  if (r.kind === 'question') {
    const all = r.questions ?? []
    // The answer goes back by the question's own text, so one that does not fit cannot be answered from afar.
    if (all.length > 10 || all.some((q) => q.question.length > 2_000 || (q.options ?? []).length > 20 || q.options?.some((o) => o.label.length > 500))) cut = true
    else ask.questions = all.map((q) => ({ question: q.question, header: clip(q.header ?? '', 80), multiSelect: !!q.multiSelect, options: (q.options ?? []).map((o) => ({ label: o.label, description: clip(o.description ?? '', 1_000) })) }))
  }
  if (r.reason) ask.reason = inSight(clip(r.reason, 2_000))
  if (r.context) ask.context = clip(r.context, 300)
  if (r.subagent !== undefined) ask.subagent = clip(r.subagent, 200)
  if (cut) ask.cut = true
  return ask
}

/** Notes of the office that name no account, folder or branch. A new one stays home until someone adds it here. */
const FAR_NOTES = [/^Compactando: /, /^Conversa compactada/, /^O contexto encheu e foi compactado sozinho/, /^Interrompido por você\.$/, /^Dormindo para liberar memória\./, /^Contexto limpo\./, /^Essa conversa nunca chegou a começar\./, /^(?:O ajudante parou|\d+ ajudantes pararam) junto com a sessão\.$/]
export const FAR_NOTE = 'Aviso do escritório: leia no computador dele.'

/** A line of an agent's log for a computer that may talk to it. The account that hit a limit stays home, and so does why the agent stopped (FAR_ERROR). */
export const farEntry = (e: LogEntry): LogEntry => ({
  id: e.id,
  t: e.t,
  kind: e.kind,
  text: e.kind === 'error' || (e.kind === 'result' && e.isError) ? FAR_ERROR : e.kind === 'system' && !FAR_NOTES.some((n) => n.test(e.text)) ? FAR_NOTE : clip(e.text, FAR_LIMITS.logText),
  ...(e.tool ? { tool: clip(e.tool, 200) } : {}),
  ...(e.isError ? { isError: true } : {}),
  ...(e.attachments?.length ? { attachments: e.attachments.slice(0, 20).map((a) => ({ name: clip(a.name, 200), kind: a.kind, size: a.size })) } : {}),
})

/**
 * The office as a computer that may see `visible` floors gets it. Anything on another floor is left
 * out, and so is what its level does not reach: a command only goes to who may answer for it.
 */
export function viewOffice(src: OfficeSource, visible: readonly string[], level: RemoteLevel = 'view'): RemoteOffice {
  const see = new Set(visible)
  const floors: RemoteFloor[] = []
  if (see.has(GROUND_FLOOR_ID)) floors.push({ id: GROUND_FLOOR_ID, name: 'Térreo' })
  let logos = REMOTE_LIMITS.logos
  for (const p of src.projects) {
    if (!see.has(p.id)) continue
    const logo = p.logo && p.logo.length <= logos ? p.logo : undefined
    logos -= logo?.length ?? 0
    floors.push({ id: p.id, name: p.name, ...(logo ? { logo } : {}), ...(p.brandColor ? { brandColor: p.brandColor } : {}), ...(p.uniform ? { uniform: true } : {}) })
  }
  const here = new Set(floors.map((f) => f.id))
  const agents: AgentSummary[] = []
  let helpers: number = REMOTE_LIMITS.helpers
  for (const a of src.agents) {
    const floor = a.project ?? GROUND_FLOOR_ID
    if (!here.has(floor)) continue
    const seen = viewAgent(a, floor, helpers)
    helpers -= seen.subagents?.length ?? 0
    agents.push(seen)
  }
  const shown = new Set(agents.map((a) => a.id))
  const closed = src.agents.filter((a) => shown.has(a.id) && isClosed(a)).map((a) => a.id)
  const mayAnswer = (agentId: string) => allows(level, 'command') && !closed.includes(agentId)
  const squads: SquadInfo[] = []
  for (const s of src.squads) {
    const floor = projectFor(src.projects, s.cwd)?.id
    if (floor && here.has(floor)) squads.push(viewSquad(s, floor))
  }
  return {
    floors,
    squads: squads.slice(0, REMOTE_LIMITS.squads),
    agents: agents.slice(0, REMOTE_LIMITS.agents),
    requests: src.requests
      .filter((r) => shown.has(r.agentId))
      .slice(-REMOTE_LIMITS.items)
      .map((r) => ({ id: r.id, agentId: r.agentId, kind: r.kind, title: clip(r.title, REMOTE_LIMITS.title), createdAt: r.createdAt, ...(mayAnswer(r.agentId) && !isHomeAsk(r) ? { ask: askOf(r) } : {}) })),
    // WARNING: a good result (and a helper's description) goes as the agent wrote it; a secret quoted there shows up on both computers.
    // Hiding the floor is the way to keep it home (docs/adr/0025).
    results: src.results
      .filter((r) => shown.has(r.agentId))
      .slice(-REMOTE_LIMITS.items)
      .map((r) => ({ id: r.id, agentId: r.agentId, text: r.isError ? FAR_ERROR : clip(r.text, REMOTE_LIMITS.result), isError: r.isError, createdAt: r.createdAt, ...(r.changes && allows(level, 'talk') ? { changes: { count: r.changes.total ?? r.changes.files.length, ...(r.changes.committed ? { committed: r.changes.committed } : {}), ...(r.changes.discarded ? { discarded: true } : {}) } } : {}) })),
    level,
    closed: closed.slice(0, REMOTE_LIMITS.agents),
  }
}

// ---------- patches ----------

export const emptyOffice = (): RemoteOffice => ({ floors: [], squads: [], agents: [], requests: [], results: [], level: 'view', closed: [] })

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What takes `prev` to `next`; null when nothing changed. Without `prev`, the whole office. */
export function diffOffice(prev: RemoteOffice | null, next: RemoteOffice): RemotePatch | null {
  if (!prev) return { full: true, ...next }
  const patch: RemotePatch = {}
  for (const k of ['floors', 'squads', 'requests', 'results', 'level', 'closed'] as const) if (!same(prev[k], next[k])) Object.assign(patch, { [k]: next[k] })
  const before = new Map(prev.agents.map((a) => [a.id, a]))
  const agents = next.agents.filter((a) => !same(before.get(a.id), a))
  const now = new Set(next.agents.map((a) => a.id))
  const gone = prev.agents.filter((a) => !now.has(a.id)).map((a) => a.id)
  if (agents.length) patch.agents = agents
  if (gone.length) patch.gone = gone
  return Object.keys(patch).length ? patch : null
}

export function applyPatch(office: RemoteOffice, patch: RemotePatch): RemoteOffice {
  const base = patch.full ? emptyOffice() : office
  const agents = new Map(base.agents.map((a) => [a.id, a]))
  for (const id of patch.gone ?? []) agents.delete(id)
  for (const a of patch.agents ?? []) agents.set(a.id, a)
  const floors = patch.floors ?? base.floors
  // An agent or squad on a floor that is not there would have nowhere to stand on screen.
  const here = new Set(floors.map((f) => f.id))
  return {
    floors,
    squads: (patch.squads ?? base.squads).filter((s) => here.has(s.cwd)),
    agents: [...agents.values()].filter((a) => here.has(a.project ?? GROUND_FLOOR_ID)),
    requests: patch.requests ?? base.requests,
    results: patch.results ?? base.results,
    level: patch.level ?? base.level,
    closed: patch.closed ?? base.closed,
  }
}

/** Each message is within its limits; many of them could still pile characters up on the floors. */
export const overcrowded = (o: RemoteOffice): boolean => o.agents.length > REMOTE_LIMITS.agents || o.agents.reduce((n, a) => n + (a.subagents?.length ?? 0), 0) > REMOTE_LIMITS.helpers

/** The same patch with every id carrying the computer it came from. */
export function prefixPatch(peer: string, p: RemotePatch): RemotePatch {
  const to = (id: string) => toPeerId(peer, id)
  const item = <T extends { id: string; agentId: string }>(x: T): T => ({ ...x, id: to(x.id), agentId: to(x.agentId) })
  return {
    ...(p.full ? { full: true } : {}),
    ...(p.floors ? { floors: p.floors.map((f) => ({ ...f, id: to(f.id) })) } : {}),
    ...(p.squads ? { squads: p.squads.map((s) => ({ ...s, cwd: to(s.cwd) })) } : {}),
    ...(p.agents
      ? {
          agents: p.agents.map((a) => ({
            ...a,
            id: to(a.id),
            cwd: to(a.cwd),
            project: to(a.project ?? GROUND_FLOOR_ID),
            ...(a.subagents ? { subagents: a.subagents.map((s) => ({ ...s, id: to(s.id) })) } : {}),
          })),
        }
      : {}),
    ...(p.gone ? { gone: p.gone.map(to) } : {}),
    ...(p.requests ? { requests: p.requests.map(item) } : {}),
    ...(p.results ? { results: p.results.map(item) } : {}),
    ...(p.level ? { level: p.level } : {}),
    ...(p.closed ? { closed: p.closed.map(to) } : {}),
  }
}

// ---------- floors on screen ----------

/** Told apart at a glance in the elevator, on the ribbon and in the agent list; by pairing order. */
export const PEER_COLORS = ['#5b9cf0', '#c98bf0', '#4fc3b0', '#f0a35b'] as const

/** Which computer a floor on screen belongs to. */
export interface FloorPeer {
  id: string
  name: string
  color: string
  online: boolean
}

/** A floor of the elevator: one of this computer, or (with `peer`) one of a paired computer. */
export type FloorView = ProjectFloor & { peer?: FloorPeer }

/** The floors a paired computer shows, as the scene draws them. The folder is the floor's own id: it matches nothing here. */
export function peerFloors(peer: FloorPeer, office: RemoteOffice): FloorView[] {
  return office.floors.map((f) => ({ ...f, cwd: f.id, peer }))
}

/** What an agent of a paired computer says over its head. `ask` in a request = you may answer it from here. */
export function farBubble(a: Pick<AgentSummary, 'status' | 'activity'>, items: { requests: RemoteRequest[]; results: RemoteResult[] }): [text: string | null, kind: 'work' | 'wait' | 'done' | 'error'] {
  const first = items.requests[0]
  if (first?.ask) return [first.kind === 'question' ? '? Tem uma pergunta para você' : first.kind === 'plan' ? '! Trouxe um plano' : '! Precisa da sua permissão', 'wait']
  if (first || a.status === 'waiting') return [first?.kind === 'question' ? '? Tem uma pergunta lá' : '! Espera resposta lá', 'wait']
  if (items.results.length) return items.results[0].isError ? ['✗ Deu problema', 'error'] : ['✓ Terminou', 'done']
  return [a.status === 'working' || a.status === 'starting' ? a.activity || 'Trabalhando' : null, 'work']
}
