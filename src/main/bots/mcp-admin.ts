import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { BOT_TEMPLATES, templateById } from '@shared/bot-templates'
import { draftFromBot, eventLabel, scheduleLabel } from '@shared/bots-view'
import { projectFor } from '@shared/projects'
import { formatWhen, isPast, scheduleError } from '@shared/schedule'
import {
  BOT_COLORS,
  BOT_GROUND_FLOOR,
  BOT_LIMITS,
  CHAT_DEFAULTS,
  EFFORT_LEVELS,
  ROUTINE_LIMITS,
  SENSITIVE_KINDS,
  SENSITIVE_LABEL,
  type AgentSummary,
  type Bot,
  type BotDraft,
  type BotEventTrigger,
  type ChatSettings,
  type EffortLevel,
  type ProjectFloor,
  type Routine,
  type Schedule,
  type Settings,
} from '@shared/types'
import { cleanBotDraft, cleanRoutineDraft, type CleanBotDraft } from '../validate'
import { cleanBotTriggerDraft } from './automation-validate'
import { automationNeedsYes, cardLine, cardText, guarded, MODE_LABEL, powerChanges, realPath, taskNeedsYes, type BotPower } from './admin-policy'
import type { BotsApi } from './api'
import type { BotToolSet } from './mcp'
import type { BotTriggers } from './triggers'
import type { RoutineScheduler } from '../routines/scheduler'

// Chat dos bots: the office server's tools that let an office agent set the bots up for the
// player (list, read, create, edit and rename, copy, delete, and their schedules and event
// automations). Only agents that are not a bot get them: a bot never edits bots. Every change
// goes through the same checks as the Chat's forms (validate.ts, automation-validate.ts), and
// what gives a bot more power, or deletes something, waits for the player's yes (admin-policy.ts).

/** A yes/no card in the office, like a tool permission. */
export interface AdminAsk {
  tool: string
  title: string
  detail: string
  input: Record<string, unknown>
}

/** What the tools reach in the app. */
export interface BotAdminHost {
  bots(): Bot[]
  api: Pick<BotsApi, 'saveBot' | 'duplicateBot' | 'deleteBot'>
  routines: Pick<RoutineScheduler, 'list' | 'save' | 'remove' | 'setEnabled' | 'setEnabledForBot'>
  triggers: Pick<BotTriggers, 'list' | 'save' | 'remove' | 'setEnabled' | 'setEnabledForBot'>
  settings(): Pick<Settings, 'projects' | 'accounts' | 'templates'> & { chat?: Partial<ChatSettings> }
  /** Shows the card to the player and waits for the answer. */
  ask(agent: AgentSummary, req: AdminAsk): Promise<{ ok: true } | { ok: false; message?: string }>
  now?: () => number
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AdminTool = SdkMcpToolDefinition<any>

export const ADMIN_INSTRUCTIONS =
  'Chat dos bots: você pode configurar os bots do Chat pela pessoa. bots_list e bot_get leem; bot_create cria (do zero ou de um modelo da galeria), ' +
  'bot_update muda e renomeia, bot_duplicate copia (já com outro nome e ajustes), bot_delete apaga. bot_schedule_save liga uma agenda (horário, intervalo ou cron) a um bot, ' +
  'bot_trigger_save liga um evento (ticket criado ou movido, ata pronta, outro bot terminou), bot_automation_update pausa, retoma ou apaga. ' +
  'Dar mais poder a um bot (modo de permissão, aprovações, conexões, pasta fora dos andares, contas, teto de gasto), dar tarefa nova a um bot que não pede tudo ' +
  'e apagar esperam o sim da pessoa no escritório: a ferramenta espera a resposta.'

const ok = (text: string) => ({ content: [{ type: 'text' as const, text }] })
const fail = (err: unknown) => ({ content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true })
const run = async (fn: () => Promise<string> | string) => {
  try {
    return ok(await fn())
  } catch (err) {
    return fail(err)
  }
}

/** Lowercase, no accents, single spaces: how names are compared. */
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
const oneLine = (s: string, max = 120) => clip(s.replace(/\s+/g, ' ').trim(), max)

const TEMPLATE_IDS = BOT_TEMPLATES.map((t) => t.id) as [string, ...string[]]
const EVENT_KINDS = ['ticket-created', 'ticket-moved', 'meeting-ata', 'bot-done'] as const
const COLUMNS = ['backlog', 'todo', 'doing', 'review', 'done'] as const

const scheduleArg = z
  .object({
    kind: z.enum(['daily', 'weekly', 'interval', 'cron', 'once']).describe('daily: todo dia; weekly: dias da semana; interval: a cada N; cron: expressão; once: uma vez'),
    time: z.string().max(5).optional().describe('daily e weekly: HH:MM, no horário do computador'),
    days: z.array(z.number().int().min(0).max(6)).max(7).optional().describe('weekly: 0 = domingo … 6 = sábado; dias úteis = [1,2,3,4,5]'),
    every: z.number().int().min(1).max(10_080).optional().describe('interval: a cada quantos'),
    unit: z.enum(['minutes', 'hours']).optional().describe('interval: minutes (15 ou mais) ou hours'),
    expr: z.string().max(200).optional().describe('cron: 5 campos (minuto hora dia mês dia-da-semana), ex.: "30 7 * * 1-5"'),
    at: z.string().max(20).optional().describe('once: AAAA-MM-DDTHH:MM'),
  })
  .describe('Quando roda, no horário do computador')

type ScheduleArg = z.infer<typeof scheduleArg>

/** The tool's schedule as a Schedule; the routine's checks (scheduleError) say what is wrong with the values. */
export function toSchedule(a: ScheduleArg): Schedule {
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined || v === '') throw new Error(`Agenda ${a.kind}: falta ${what}.`)
    return v
  }
  switch (a.kind) {
    case 'daily':
      return { kind: 'daily', time: need(a.time, 'time (HH:MM)') }
    case 'weekly':
      return { kind: 'weekly', days: need(a.days, 'days (0 = domingo … 6 = sábado)'), time: need(a.time, 'time (HH:MM)') }
    case 'interval':
      return { kind: 'interval', every: need(a.every, 'every'), unit: a.unit ?? 'minutes' }
    case 'cron':
      return { kind: 'cron', expr: need(a.expr, 'expr (5 campos)') }
    case 'once':
      return { kind: 'once', at: need(a.at, 'at (AAAA-MM-DDTHH:MM)') }
  }
}

/** The bot fields an agent may set, shared by create, update and duplicate. */
const botFields = {
  tagline: z.string().max(400).optional().describe(`Uma linha para a galeria e o perfil, até ${BOT_LIMITS.tagline} letras`),
  role: z.string().max(BOT_LIMITS.role).optional().describe('A função: quem o bot é, o que faz, passo a passo, e o que nunca faz. Vai no prompt de sistema dele'),
  floor: z.string().max(200).optional().describe('Andar: o nome ou id de um projeto, ou "Térreo" (aí diga a pasta em cwd)'),
  cwd: z.string().max(4096).optional().describe('Pasta onde o bot trabalha; só vale no Térreo'),
  model: z.string().max(64).optional().describe('Modelo, ex.: opus, sonnet, haiku; "" volta ao padrão do andar'),
  effort: z.enum(['', ...EFFORT_LEVELS] as ['', ...EffortLevel[]]).optional().describe('Esforço; "" volta ao padrão'),
  color: z.enum(BOT_COLORS).optional().describe('Cor do avatar'),
  permission_mode: z.enum(['default', 'acceptEdits', 'auto', 'plan']).optional().describe('default = pedir permissão (padrão). Os outros pedem o sim da pessoa'),
  ask_before: z
    .array(z.enum(['send', 'publish', 'delete', 'pay', 'push']))
    .optional()
    .describe('Ações que sempre esperam o sim: send, publish, delete, pay, push. Padrão: todas. Tirar alguma pede o sim da pessoa'),
  apps: z.union([z.literal('all'), z.array(z.string().max(100))]).optional().describe('Servidores MCP que o bot vê: "all" ou uma lista de nomes; o office está sempre ligado'),
  worktree: z.boolean().optional().describe('Trabalha numa worktree git própria (bom para bots que editam código)'),
  daily_budget_usd: z.number().min(0).max(10_000).optional().describe('Teto de gasto por dia em US$; 0 = sem teto além do teto por agente'),
  accounts: z.array(z.string().max(200)).max(50).optional().describe('Contas do Claude (ids) escolhidas à mão; [] volta às do andar'),
}

type BotFieldArgs = { [K in keyof typeof botFields]?: z.infer<(typeof botFields)[K]> } & { name?: string }

const power = (b: Pick<Bot, keyof BotPower> | CleanBotDraft): BotPower => ({
  role: b.role,
  permissionMode: b.permissionMode ?? 'default',
  askBefore: b.askBefore ?? [...SENSITIVE_KINDS],
  apps: b.apps ?? 'all',
  worktree: b.worktree ?? false,
  floor: b.floor,
  cwd: b.cwd,
  accounts: b.accounts,
  dailyBudgetUsd: b.dailyBudgetUsd ?? 0,
})

/**
 * The tool factory for BotTools.setAdmin (bots/mcp.ts): built per agent, per query.
 */
export function adminTools(host: BotAdminHost): (agent: AgentSummary) => BotToolSet {
  return (agent) => {
    const projects = (): ProjectFloor[] => host.settings().projects
    const floorName = (id: string) => (id === BOT_GROUND_FLOOR ? 'Térreo' : (projects().find((p) => p.id === id)?.name ?? id))
    const place = (b: Pick<Bot, 'floor' | 'cwd'>) => (b.floor === BOT_GROUND_FLOOR ? `Térreo, pasta ${b.cwd ?? '?'}` : floorName(b.floor))
    const now = () => (host.now ?? Date.now)()

    const findBot = (ref: string): Bot => {
      const r = ref.trim()
      const list = host.bots()
      const byId = list.find((b) => b.id === r)
      if (byId) return byId
      const hits = list.filter((b) => norm(b.name) === norm(r))
      if (hits.length === 1) return hits[0]
      if (hits.length > 1) throw new Error(`Há ${hits.length} bots chamados "${r}". Use o id: ${hits.map((b) => `${b.id} (${place(b)})`).join('; ')}.`)
      throw new Error(`Não achei o bot "${r}". Use bots_list para ver os nomes e ids.`)
    }
    const findFloor = (raw: string): string => {
      const k = norm(raw)
      if (k === 'terreo' || raw === BOT_GROUND_FLOOR) return BOT_GROUND_FLOOR
      const p = projects().find((x) => x.id === raw || norm(x.name) === k)
      if (!p) throw new Error(`Não achei o andar "${raw}". Andares: Térreo, ${projects().map((x) => x.name).join(', ') || 'nenhum projeto'}.`)
      return p.id
    }
    /** Where a bot made by this agent goes when it names no floor: the agent's floor, or its folder on the ground floor. */
    const myPlace = (): Pick<BotDraft, 'floor' | 'cwd'> => {
      const p = projects().find((x) => x.id === agent.project) ?? projectFor(projects(), agent.cwd)
      return p ? { floor: p.id } : { floor: BOT_GROUND_FLOOR, cwd: agent.cwd }
    }
    /** Folders a bot may work in without a yes: the floors' and this agent's own. */
    const safeFolders = () => [...projects().map((p) => p.cwd), agent.cwd].filter(Boolean)
    const routinesOf = (botId: string) => host.routines.list().filter((r) => r.who.kind === 'bot' && r.who.botId === botId)
    const triggersOf = (botId: string) => host.triggers.list().filter((t) => t.botId === botId)
    /**
     * A bot that stops asking for everything runs the job and the tasks it already has without
     * asking, and an agent may have written them while it still asked (no yes then). So the card
     * that lets it stop asking shows them; `autosOf` is whose automations it gets.
     */
    const unguardedJobs = (before: Pick<Bot, 'permissionMode' | 'askBefore' | 'role'>, after: Pick<Bot, 'permissionMode' | 'askBefore' | 'role'>, autosOf?: string) => {
      if (!guarded(before) || guarded(after)) return []
      const autos = autosOf
        ? [
            ...routinesOf(autosOf).map((r) => `"${cardLine(r.name)}"${r.enabled ? '' : ' (pausada)'}: ${r.prompt.trim() ? cardText(r.prompt) : 'a função do bot'}`),
            ...triggersOf(autosOf).map((t) => `"${cardLine(t.name)}"${t.enabled ? '' : ' (pausado)'}: ${cardText(t.prompt)}`),
          ]
        : []
      // A new role is already on the card, by powerChanges.
      const role = after.role === before.role ? [`Função que passa a rodar sem pedir tudo: ${cardText(after.role)}`] : []
      return [...role, ...autos.map((a) => `Automação que passa a rodar sem pedir tudo: ${a}`)]
    }
    /** A task on the card: whose it is, and all of it. */
    const taskLine = (what: string, bot: Pick<Bot, 'permissionMode'>, task: string) => `${what} para um bot em "${MODE_LABEL[bot.permissionMode]}" que não pede tudo: ${cardText(task)}`
    /**
     * The card waits for the player, and meanwhile the bot (or its automations) may change, by
     * another call of the agent too. The yes covers only the lines it showed: when the change,
     * read again now, has a line that was not there, nothing is saved.
     */
    const stillCovered = (shown: string[], now: string[]) => {
      if (now.some((r) => !shown.includes(r))) throw new Error('O bot mudou enquanto o cartão esperava a resposta, e o sim não cobre o que mudou. Nada mudou: peça de novo.')
    }

    /** The draft fields the tool's arguments set; undefined ones stay as they are. */
    const patchOf = (a: BotFieldArgs): Partial<BotDraft> => {
      const p: Partial<BotDraft> = {}
      if (a.name !== undefined) p.name = a.name
      if (a.tagline !== undefined) p.tagline = a.tagline
      if (a.role !== undefined) p.role = a.role
      if (a.floor !== undefined) {
        p.floor = findFloor(a.floor)
        if (p.floor !== BOT_GROUND_FLOOR) p.cwd = undefined
      }
      if (a.cwd !== undefined) {
        // Saved as the real path: a symlink swapped after the check cannot move the bot elsewhere.
        p.cwd = realPath(a.cwd) ?? a.cwd
        if (a.floor === undefined) p.floor = BOT_GROUND_FLOOR
      }
      if (a.model !== undefined) p.model = a.model || undefined
      if (a.effort !== undefined) p.effort = a.effort || undefined
      if (a.color !== undefined) p.color = a.color
      if (a.permission_mode !== undefined) p.permissionMode = a.permission_mode
      if (a.ask_before !== undefined) p.askBefore = a.ask_before
      if (a.apps !== undefined) p.apps = a.apps
      if (a.worktree !== undefined) p.worktree = a.worktree
      if (a.daily_budget_usd !== undefined) p.dailyBudgetUsd = a.daily_budget_usd
      if (a.accounts !== undefined) p.accounts = a.accounts.length ? a.accounts : undefined
      return p
    }
    /** The form's checks, before anything changes: the same messages the form shows. */
    const check = (draft: BotDraft): CleanBotDraft => cleanBotDraft(draft, { settings: host.settings() })

    /** Waits for the player's yes when there are reasons; throws on a no. */
    const confirm = async (toolName: string, title: string, reasons: string[], input: Record<string, unknown>) => {
      if (!reasons.length) return
      const answer = await host.ask(agent, { tool: `mcp__office__${toolName}`, title: cardLine(title), detail: reasons.map((r) => `• ${r}`).join('\n'), input })
      if (!answer.ok) throw new Error(`A pessoa não aprovou${answer.message ? `: ${answer.message}` : '.'} Nada mudou.`)
    }

    const describeRoutine = (r: Routine) =>
      `- ${r.id} · agenda "${r.name}" · ${scheduleLabel(r.schedule)} · ${r.enabled ? (r.nextAt ? `próxima ${formatWhen(r.nextAt, now())}` : 'ligada, sem próxima') : 'pausada'}` +
      (r.prompt ? ` · tarefa: ${oneLine(r.prompt)}` : ' · tarefa: a função do bot')
    const describeTrigger = (t: BotEventTrigger) => {
      const other = t.filter.botId ? host.bots().find((b) => b.id === t.filter.botId)?.name : undefined
      const where = t.filter.floor ? ` · andar ${floorName(t.filter.floor)}` : ''
      return `- ${t.id} · evento "${t.name}" · ${eventLabel(t.kind, t.filter, other)}${where} · ${t.enabled ? 'ligado' : 'pausado'} · até ${t.maxPerHour}/h · tarefa: ${oneLine(t.prompt)}`
    }
    const summary = (b: Bot) => {
      const r = routinesOf(b.id)
      const t = triggersOf(b.id)
      const autos = [r.length ? `${r.length} agenda${r.length > 1 ? 's' : ''} (${r.map((x) => scheduleLabel(x.schedule)).join('; ')})` : '', t.length ? `${t.length} evento${t.length > 1 ? 's' : ''}` : '']
        .filter(Boolean)
        .join(', ')
      return `${b.name} · id ${b.id} · ${place(b)} · ${MODE_LABEL[b.permissionMode]}${autos ? ` · ${autos}` : ''}${b.hidden ? ' · escondido' : ''}${b.tagline ? ` · ${b.tagline}` : ''}`
    }
    const details = (b: Bot) => {
      const held = b.askBefore.length === SENSITIVE_KINDS.length ? 'todas' : b.askBefore.length ? b.askBefore.map((k) => SENSITIVE_LABEL[k]).join(', ') : 'nenhuma'
      const autos = [...routinesOf(b.id).map(describeRoutine), ...triggersOf(b.id).map(describeTrigger)]
      const lines: (string | null)[] = [
        `${b.name} (id ${b.id})`,
        b.tagline ? `Linha: ${b.tagline}` : null,
        `Andar: ${place(b)}`,
        `Modelo: ${b.model ?? 'padrão do andar'}${b.effort ? ` · esforço ${b.effort}` : ''}`,
        `Modo: ${MODE_LABEL[b.permissionMode]} · pede o sim antes de (ações sensíveis): ${held}`,
        `Conexões: ${b.apps === 'all' ? 'todas' : b.apps.length ? b.apps.join(', ') : 'só o office'} · worktree própria: ${b.worktree ? 'sim' : 'não'}`,
        `Teto por dia: ${b.dailyBudgetUsd > 0 ? `US$ ${b.dailyBudgetUsd}` : 'sem teto'} · contas: ${b.accounts?.length ? b.accounts.join(', ') : 'as do andar'}`,
        b.templateId ? `Modelo da galeria: ${b.templateId}` : null,
        '',
        'Automações:',
        ...(autos.length ? autos : ['- nenhuma']),
        '',
        'Função:',
        b.role,
      ]
      return lines.filter((l) => l !== null).join('\n')
    }

    /** A schedule routine for the bot: created, or the one with `id` changed. */
    /** Unset fields keep `old`'s (the routine being changed). */
    const saveSchedule = (bot: Bot, a: { name?: string; schedule?: Schedule; task?: string; enabled?: boolean; missed?: 'run' | 'skip' }, old?: Routine) => {
      const schedule = a.schedule ?? old?.schedule
      if (!schedule) throw new Error('Diga quando roda em schedule (kind e os campos dele).')
      const draft = cleanRoutineDraft(
        {
          ...(old ? { id: old.id } : {}),
          name: a.name ?? old?.name ?? clip(bot.name, ROUTINE_LIMITS.name),
          prompt: a.task ?? old?.prompt ?? '',
          who: { kind: 'bot', botId: bot.id },
          schedule,
          enabled: a.enabled ?? old?.enabled ?? true,
          missed: a.missed ?? old?.missed ?? 'run',
        },
        { settings: host.settings(), agents: [], bots: host.bots(), now: now() },
      )
      return host.routines.save(draft)
    }
    const scheduleLine = (r: Routine) =>
      `"${r.name}" (id ${r.id}) · ${scheduleLabel(r.schedule)} · ${r.enabled ? (r.nextAt ? `próxima ${formatWhen(r.nextAt, now())}` : 'sem próxima') : 'pausada'}`

    const tools = [
      tool(
        'bots_list',
        'Lista os bots do Chat: nome, id, andar, modo, automações. Uma linha por bot.',
        { floor: z.string().max(200).optional().describe('Só os de um andar (nome ou id); omita para todos') },
        (args) =>
          run(() => {
            const floor = args.floor ? findFloor(args.floor) : undefined
            const list = host.bots().filter((b) => !floor || b.floor === floor)
            if (!list.length) return floor ? `Nenhum bot em ${floorName(floor)}.` : 'Nenhum bot ainda. Crie com bot_create.'
            return list.map(summary).join('\n')
          }),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'bot_get',
        'Lê um bot inteiro: função, andar, modelo, permissões, conexões e as automações com os ids.',
        { bot: z.string().max(200).describe('Nome ou id do bot') },
        (args) => run(() => details(findBot(args.bot))),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'bot_create',
        'Cria um bot no Chat, do zero (name e role) ou de um modelo da galeria (template). Com schedule, já liga a agenda.',
        {
          name: z.string().max(200).optional().describe(`Nome, até ${BOT_LIMITS.name} letras; com template, o padrão é o do modelo`),
          template: z
            .enum(TEMPLATE_IDS)
            .optional()
            .describe(`Modelo da galeria: ${BOT_TEMPLATES.map((t) => `${t.id} (${t.tagline})`).join('; ')}`),
          ...botFields,
          schedule: scheduleArg.optional(),
          schedule_task: z.string().max(ROUTINE_LIMITS.prompt).optional().describe('Tarefa da agenda; omita para o bot fazer a função dele'),
        },
        (args) =>
          run(async () => {
            const template = templateById(args.template)
            const base: BotDraft = {
              name: template?.name ?? '',
              tagline: template?.tagline ?? '',
              role: template?.role ?? '',
              color: template?.color ?? BOT_COLORS[0],
              ...myPlace(),
              permissionMode: template?.permissionMode ?? 'default',
              askBefore: [...(template?.askBefore ?? SENSITIVE_KINDS)],
              apps: 'all',
              worktree: template?.worktree ?? false,
              dailyBudgetUsd: 0,
              ...(template ? { templateId: template.id } : {}),
            }
            const draft: BotDraft = { ...base, ...patchOf(args) }
            const after = check(draft)
            const schedule = args.schedule ? toSchedule(args.schedule) : undefined
            // A schedule that cannot run stops everything before the bot exists.
            const problem = schedule && (scheduleError(schedule) ?? (isPast(schedule, now()) ? 'Esse horário já passou. Escolha uma data no futuro.' : null))
            if (problem) throw new Error(`${problem} Nada foi criado.`)
            // The baseline is what the gallery gives (a template's own settings need no yes), in no folder yet.
            const baseline: BotPower = { ...power({ ...after, ...base, accounts: undefined, dailyBudgetUsd: 0 } as CleanBotDraft), floor: '', cwd: undefined }
            const reasons = powerChanges(baseline, power(after), safeFolders())
            if (schedule && args.schedule_task && taskNeedsYes(after, args.schedule_task)) reasons.push(taskLine('Agenda com tarefa própria', after, args.schedule_task))
            await confirm('bot_create', `Posso criar o bot ${after.name}?`, reasons, args as Record<string, unknown>)
            const bot = host.api.saveBot(draft)
            let line = `Criei o bot ${bot.name} (id ${bot.id}) em ${place(bot)}, modo ${MODE_LABEL[bot.permissionMode]}.`
            if (args.schedule) {
              try {
                const r = saveSchedule(bot, { schedule, task: args.schedule_task })
                line += ` Agenda ligada: ${scheduleLine(r)}.`
              } catch (err) {
                line += ` A agenda não foi ligada: ${err instanceof Error ? err.message : String(err)} Ligue com bot_schedule_save.`
              }
            } else if (template?.schedule || template?.event) {
              line += ` O modelo sugere ${template.schedule ? `a agenda "${scheduleLabel(template.schedule)}"` : `o evento "${eventLabel(template.event!.kind, { tags: template.event!.tags })}"`}: ligue com ${template.schedule ? 'bot_schedule_save' : 'bot_trigger_save'} se a pessoa quiser.`
            }
            return line
          }),
      ),
      tool(
        'bot_update',
        'Muda um bot: renomeia (name), troca a função, o andar, o modelo, as permissões… Só os campos enviados mudam.',
        { bot: z.string().max(200).describe('Nome ou id do bot'), name: z.string().max(200).optional().describe('Nome novo'), ...botFields },
        (args) =>
          run(async () => {
            const before = findBot(args.bot)
            const patch = patchOf(args)
            if (!Object.keys(patch).length) throw new Error('Nada para mudar: mande ao menos um campo (name, role, floor…).')
            const after = check({ ...draftFromBot(before), ...patch })
            const reasons = [...powerChanges(power(before), power(after), safeFolders()), ...unguardedJobs(before, after, before.id)]
            await confirm('bot_update', `Posso mudar o bot ${before.name}?`, reasons, args as Record<string, unknown>)
            // The bot may have changed (or gone) while the card waited: apply the patch to what it is now, if the yes still covers it.
            const fresh = findBot(before.id)
            const now = check({ ...draftFromBot(fresh), ...patch })
            stillCovered(reasons, [...powerChanges(power(fresh), power(now), safeFolders()), ...unguardedJobs(fresh, now, fresh.id)])
            const bot = host.api.saveBot({ ...draftFromBot(fresh), ...patch })
            // Agendas named after the bot (the default name) follow the new name.
            if (bot.name !== before.name) for (const r of routinesOf(bot.id)) if (r.name === before.name) saveSchedule(bot, { name: clip(bot.name, ROUTINE_LIMITS.name) }, r)
            const renamed = bot.name !== before.name ? ` Agora se chama ${bot.name}.` : ''
            return `Bot ${before.name} atualizado (${Object.keys(patch).join(', ')}).${renamed}`
          }),
      ),
      tool(
        'bot_duplicate',
        'Copia um bot (função, ajustes e memória; sem a conversa), já com outro nome e os ajustes que mandar. As automações vêm pausadas.',
        {
          bot: z.string().max(200).describe('Nome ou id do bot a copiar'),
          name: z.string().max(200).optional().describe('Nome da cópia; padrão: "<nome> (cópia)"'),
          copy_automations: z.boolean().default(true).describe('Copia as agendas e eventos do original, pausados'),
          ...botFields,
        },
        (args) =>
          run(async () => {
            const src = findBot(args.bot)
            const patch = patchOf(args)
            const after = check({ ...draftFromBot(src), id: undefined, ...patch, name: patch.name ?? clip(`${src.name} (cópia)`, BOT_LIMITS.name) })
            const reasons = [...powerChanges(power(src), power(after), safeFolders()), ...unguardedJobs(src, after, args.copy_automations ? src.id : undefined)]
            await confirm('bot_duplicate', `Posso copiar o bot ${src.name}?`, reasons, args as Record<string, unknown>)
            const srcNow = findBot(src.id)
            const afterNow = check({ ...draftFromBot(srcNow), id: undefined, ...patch, name: patch.name ?? clip(`${srcNow.name} (cópia)`, BOT_LIMITS.name) })
            stillCovered(reasons, [...powerChanges(power(srcNow), power(afterNow), safeFolders()), ...unguardedJobs(srcNow, afterNow, args.copy_automations ? srcNow.id : undefined)])
            let copy = host.api.duplicateBot(src.id)
            if (Object.keys(patch).length) copy = host.api.saveBot({ ...draftFromBot(copy), ...patch })
            let copied = 0
            const problems: string[] = []
            if (args.copy_automations) {
              for (const r of routinesOf(src.id)) {
                try {
                  const name = r.name === src.name ? clip(copy.name, ROUTINE_LIMITS.name) : r.name
                  saveSchedule(copy, { name, schedule: r.schedule, task: r.prompt, enabled: false, missed: r.missed })
                  copied++
                } catch (err) {
                  problems.push(`${r.name}: ${err instanceof Error ? err.message : String(err)}`)
                }
              }
              const perHourDefault = { ...CHAT_DEFAULTS, ...host.settings().chat }.maxEventRunsPerHour
              for (const t of triggersOf(src.id)) {
                try {
                  host.triggers.save(
                    cleanBotTriggerDraft(
                      { botId: copy.id, name: t.name, kind: t.kind, filter: t.filter, prompt: t.prompt, enabled: false, maxPerHour: t.maxPerHour },
                      { bots: host.bots(), projects: projects(), perHourDefault },
                    ),
                  )
                  copied++
                } catch (err) {
                  problems.push(`${t.name}: ${err instanceof Error ? err.message : String(err)}`)
                }
              }
            }
            const autos = copied ? ` Copiei ${copied} automaç${copied > 1 ? 'ões' : 'ão'}, pausada${copied > 1 ? 's' : ''}: retome com bot_automation_update (action resume, bot ${copy.id}).` : ''
            const bad = problems.length ? ` Não copiei: ${problems.join('; ')}.` : ''
            return `Copiei ${src.name} como ${copy.name} (id ${copy.id}) em ${place(copy)}.${autos}${bad}`
          }),
      ),
      tool(
        'bot_delete',
        'Apaga um bot: a conversa, a memória e as automações dele vão junto. Espera o sim da pessoa.',
        { bot: z.string().max(200).describe('Nome ou id do bot') },
        (args) =>
          run(async () => {
            const bot = findBot(args.bot)
            const n = routinesOf(bot.id).length + triggersOf(bot.id).length
            await confirm('bot_delete', `Posso apagar o bot ${bot.name}?`, ['Apaga a conversa e a memória do bot', ...(n ? [`Apaga ${n} automaç${n > 1 ? 'ões' : 'ão'}`] : [])], args as Record<string, unknown>)
            host.api.deleteBot(findBot(bot.id).id)
            return `Apaguei o bot ${bot.name}${n ? ` e ${n} automaç${n > 1 ? 'ões' : 'ão'}` : ''}.`
          }),
      ),
      tool(
        'bot_schedule_save',
        'Liga uma agenda a um bot (vira uma rotina que o bot roda): todo dia, dias da semana, intervalo, cron ou uma vez. Com automation (id), muda essa agenda.',
        {
          bot: z.string().max(200).describe('Nome ou id do bot'),
          automation: z.string().max(64).optional().describe('Id de uma agenda do bot para mudar; omita para criar'),
          name: z.string().max(200).optional().describe(`Nome da agenda, até ${ROUTINE_LIMITS.name} letras; padrão: o nome do bot`),
          schedule: scheduleArg.optional().describe('Quando roda; obrigatório ao criar'),
          task: z.string().max(ROUTINE_LIMITS.prompt).optional().describe('O que o bot faz nessa hora; omita (ou "") para ele fazer a função dele'),
          enabled: z.boolean().optional().describe('Ligada (padrão) ou pausada'),
          missed: z.enum(['run', 'skip']).optional().describe('Se o app estava fechado na hora: run roda ao abrir (padrão), skip pula'),
        },
        (args) =>
          run(async () => {
            const botId = findBot(args.bot).id
            /** The bot and its schedule now, and what needs a yes: read again after the card, which may wait long. */
            const look = () => {
              const bot = findBot(botId)
              // Only this bot's own: an id from another bot would move that schedule, task and all, with no yes.
              const old = args.automation ? routinesOf(bot.id).find((r) => r.id === args.automation) : undefined
              if (args.automation && !old) throw new Error(`Não achei a agenda ${args.automation} em ${bot.name}. Veja os ids com bot_get.`)
              const task = args.task ?? old?.prompt ?? ''
              const reasons = automationNeedsYes(bot, task, args.enabled ?? old?.enabled ?? true, old) ? [taskLine('Tarefa de agenda', bot, task)] : []
              return { bot, old, task, reasons }
            }
            const asked = look()
            const title =
              asked.old && !taskNeedsYes(asked.bot, asked.task, asked.old.prompt)
                ? `Posso religar a agenda "${asked.old.name}" de ${asked.bot.name}?`
                : `Posso dar uma tarefa nova ao bot ${asked.bot.name}?`
            await confirm('bot_schedule_save', title, asked.reasons, args as Record<string, unknown>)
            const { bot, old, reasons } = look()
            stillCovered(asked.reasons, reasons)
            const r = saveSchedule(bot, { ...args, schedule: args.schedule ? toSchedule(args.schedule) : undefined }, old)
            return `${old ? 'Agenda mudada' : 'Agenda ligada'} em ${bot.name}: ${scheduleLine(r)}.`
          }),
      ),
      tool(
        'bot_trigger_save',
        'Liga um evento do escritório a um bot: ticket criado, ticket movido, ata pronta ou outro bot terminou. Com automation (id), muda esse evento.',
        {
          bot: z.string().max(200).describe('Nome ou id do bot que roda'),
          automation: z.string().max(64).optional().describe('Id de um evento do bot para mudar; omita para criar'),
          event: z.enum(EVENT_KINDS).optional().describe('ticket-created, ticket-moved, meeting-ata ou bot-done; obrigatório ao criar'),
          task: z.string().max(ROUTINE_LIMITS.prompt).optional().describe('O que o bot faz quando o evento acontece; obrigatório ao criar'),
          name: z.string().max(200).optional().describe(`Nome, até ${ROUTINE_LIMITS.name} letras; padrão: a frase do evento`),
          tags: z.array(z.string().max(40)).max(20).optional().describe('ticket-created e ticket-moved: só tickets com estas tags'),
          column: z.enum(COLUMNS).optional().describe('ticket-moved: só quando vai para esta coluna'),
          floor: z.string().max(200).optional().describe('Tickets e atas: só deste andar (nome ou id)'),
          after_bot: z.string().max(200).optional().describe('bot-done: nome ou id do bot esperado; omita para qualquer outro'),
          only_ok: z.boolean().optional().describe('bot-done: só quando o outro bot terminou bem'),
          max_per_hour: z.number().int().min(1).max(BOT_LIMITS.perHourMax).optional().describe('Rodadas por hora, no máximo'),
          enabled: z.boolean().optional().describe('Ligado (padrão) ou pausado'),
        },
        (args) =>
          run(async () => {
            const botId = findBot(args.bot).id
            /** The bot, the event as it will be saved, and what needs a yes: read again after the card, which may wait long. */
            const look = () => {
              const bot = findBot(botId)
              // Only this bot's own: an id from another bot would move that event, task and all.
              const old = args.automation ? triggersOf(bot.id).find((t) => t.id === args.automation) : undefined
              if (args.automation && !old) throw new Error(`Não achei o evento ${args.automation} em ${bot.name}. Veja os ids com bot_get.`)
              const kind = args.event ?? old?.kind
              if (!kind) throw new Error('Diga qual evento em event: ticket-created, ticket-moved, meeting-ata ou bot-done.')
              const prompt = args.task ?? old?.prompt ?? ''
              const same = old && old.kind === kind
              const filter: BotEventTrigger['filter'] = {
                ...(args.floor !== undefined ? (args.floor ? { floor: findFloor(args.floor) } : {}) : same && old.filter.floor ? { floor: old.filter.floor } : {}),
                ...(args.tags !== undefined ? { tags: args.tags } : same && old.filter.tags ? { tags: old.filter.tags } : {}),
                ...(args.column !== undefined ? { column: args.column } : same && old.filter.column ? { column: old.filter.column } : {}),
                ...(args.after_bot !== undefined ? (args.after_bot ? { botId: findBot(args.after_bot).id } : {}) : same && old.filter.botId ? { botId: old.filter.botId } : {}),
                ...(args.only_ok !== undefined ? { onlyOk: args.only_ok } : same && old.filter.onlyOk ? { onlyOk: true } : {}),
              }
              const other = filter.botId ? host.bots().find((b) => b.id === filter.botId)?.name : undefined
              const draft = cleanBotTriggerDraft(
                {
                  ...(old ? { id: old.id } : {}),
                  botId: bot.id,
                  name: args.name ?? old?.name ?? clip(eventLabel(kind, filter, other), ROUTINE_LIMITS.name),
                  kind,
                  filter,
                  prompt,
                  enabled: args.enabled ?? old?.enabled ?? true,
                  maxPerHour: args.max_per_hour ?? old?.maxPerHour,
                },
                { bots: host.bots(), projects: projects(), perHourDefault: { ...CHAT_DEFAULTS, ...host.settings().chat }.maxEventRunsPerHour },
              )
              const reasons = automationNeedsYes(bot, draft.prompt, draft.enabled, old) ? [taskLine('Tarefa de evento', bot, draft.prompt)] : []
              return { bot, old, other, draft, reasons }
            }
            const asked = look()
            const title =
              asked.old && !taskNeedsYes(asked.bot, asked.draft.prompt, asked.old.prompt)
                ? `Posso religar o evento "${asked.old.name}" de ${asked.bot.name}?`
                : `Posso dar uma tarefa nova ao bot ${asked.bot.name}?`
            await confirm('bot_trigger_save', title, asked.reasons, args as Record<string, unknown>)
            const { bot, old, other, draft, reasons } = look()
            stillCovered(asked.reasons, reasons)
            const t = host.triggers.save(draft)
            return `${old ? 'Evento mudado' : 'Evento ligado'} em ${bot.name}: "${t.name}" (id ${t.id}) · ${eventLabel(t.kind, t.filter, other)} · ${t.enabled ? 'ligado' : 'pausado'} · até ${t.maxPerHour}/h.`
          }),
      ),
      tool(
        'bot_automation_update',
        'Pausa, retoma ou apaga uma automação de bot (agenda ou evento, pelo id), ou pausa e retoma todas de um bot (pelo bot). Apagar espera o sim da pessoa.',
        {
          action: z.enum(['pause', 'resume', 'delete']),
          automation: z.string().max(64).optional().describe('Id da agenda ou do evento (bot_get mostra)'),
          bot: z.string().max(200).optional().describe('Sem automation: todas as automações deste bot (só pause e resume)'),
        },
        (args) =>
          run(async () => {
            const on = args.action === 'resume'
            if (!args.automation) {
              if (!args.bot) throw new Error('Diga qual automação (automation) ou de qual bot (bot).')
              if (args.action === 'delete') throw new Error('Para apagar, diga qual automação pelo id (bot_get mostra).')
              const bot = findBot(args.bot)
              const reasons = () => {
                const b = findBot(bot.id)
                if (!on || guarded(b)) return []
                return [...routinesOf(b.id), ...triggersOf(b.id)].filter((a) => !a.enabled && a.prompt.trim()).map((a) => taskLine(`Tarefa de "${cardLine(a.name)}"`, b, a.prompt))
              }
              const shown = reasons()
              await confirm('bot_automation_update', `Posso retomar as automações de ${bot.name}?`, shown, args as Record<string, unknown>)
              stillCovered(shown, reasons())
              const n = host.routines.setEnabledForBot(bot.id, on) + host.triggers.setEnabledForBot(bot.id, on)
              return n ? `${on ? 'Retomei' : 'Pausei'} ${n} automaç${n > 1 ? 'ões' : 'ão'} de ${bot.name}.` : `Nada a ${on ? 'retomar' : 'pausar'} em ${bot.name}.`
            }
            const r = host.routines.list().find((x) => x.id === args.automation && x.who.kind === 'bot')
            const t = r ? undefined : host.triggers.list().find((x) => x.id === args.automation)
            if (!r && !t) throw new Error(`Não achei a automação ${args.automation}. Veja os ids com bot_get.`)
            const botId = r ? (r.who as { botId: string }).botId : t!.botId
            const botName = host.bots().find((b) => b.id === botId)?.name ?? 'bot apagado'
            const name = r?.name ?? t!.name
            if (args.action === 'delete') {
              await confirm('bot_automation_update', `Posso apagar a automação "${name}" de ${botName}?`, [r ? `Agenda: ${scheduleLabel(r.schedule)}` : `Evento: ${eventLabel(t!.kind, t!.filter)}`], args as Record<string, unknown>)
              if (r) host.routines.remove(r.id)
              else host.triggers.remove(t!.id)
              return `Apaguei a automação "${name}" de ${botName}.`
            }
            // Resuming starts a task running on its own: on a bot that does not ask for everything, it waits for a yes.
            const reasons = () => {
              const owner = host.bots().find((b) => b.id === botId)
              const a = [...host.routines.list(), ...host.triggers.list()].find((x) => x.id === args.automation)
              return on && a && !a.enabled && owner && !guarded(owner) && a.prompt.trim() ? [taskLine('Tarefa', owner, a.prompt)] : []
            }
            const shown = reasons()
            await confirm('bot_automation_update', `Posso retomar a automação "${name}" de ${botName}?`, shown, args as Record<string, unknown>)
            stillCovered(shown, reasons())
            if (r) {
              const x = host.routines.setEnabled(r.id, on)
              return `${on ? 'Retomei' : 'Pausei'} "${name}" de ${botName}${on && x.nextAt ? `: próxima ${formatWhen(x.nextAt, now())}` : ''}.`
            }
            host.triggers.setEnabled(t!.id, on)
            return `${on ? 'Retomei' : 'Pausei'} "${name}" de ${botName}.`
          }),
      ),
    ] as unknown as AdminTool[]
    return { tools, instructions: [ADMIN_INSTRUCTIONS] }
  }
}
