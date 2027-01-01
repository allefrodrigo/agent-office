import { z } from 'zod'
import { EFFORT_LEVELS, type AgentStatus, type EffortLevel, type RemoteLog, type RemotePatch, type RemotePresence } from '@shared/types'
import { REMOTE_LIMITS as L } from '@shared/remote'
import { FAR_LIMITS as F, FAR_MODES, type FarCall, type FarMethod, type FarReply } from '@shared/remote-calls'
import { changedPathSchema, commitMessageSchema, LOGO_RE, MAX_LOGO_CHARS, PERMISSION_MODES } from '../validate'
import { saneLogo } from './logo'

// Everything the other computer sends goes through here, on both sides. It is one of the
// player's own machines, but a taken one must not reach the page, the disk or the agents.

const id = z.string().min(1).max(L.id)
/** One line on screen. Control characters go, and with them the ones that turn text around; emoji stay joined. */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/[^\P{C}\u200d]|[\p{Zl}\p{Zp}]/gu, ' '))
/** What a floor or an agent is called; never blank, so there is always something to click and read. */
const label = (max: number, blank: string) => text(max).transform((s) => s.trim() || blank)
/** Text of many lines (markdown). */
const page = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/[^\P{C}\u200d\n\t]/gu, ''))
const count = z.number().int().min(0).max(1_000_000)
const time = z.number().finite().min(0).max(8_640_000_000_000)
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
const key32 = z.string().max(64).refine((s) => Buffer.from(s, 'base64').length === 32)
const proof = z.string().max(200)
/** A computer's name: one line, nothing invisible, and at least one letter or digit to tell it by. */
export const nameSchema = z
  .string()
  .max(400)
  .transform((s) => s.replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, L.name))
  .pipe(z.string().regex(/[\p{L}\p{N}]/u))
const platform = z.string().regex(/^[a-z0-9]{1,16}$/)

// ---------- handshake ----------

/** The newest thing the other side can say (FEATURES). Older apps do not send it. */
const features = z.number().int().min(1).max(1_000).catch(1)
export const guestAuthSchema = z.object({ key: key32, sig: proof, name: nameSchema, platform, features })
export const pairAuthSchema = guestAuthSchema.extend({ code: proof, port: z.number().int().min(1).max(65_535), share: z.boolean() })
/** `boot` changes each time the app opens over there: an order it may have taken before that is not sent again. */
export const hostAuthSchema = z.object({ key: key32, sig: proof, name: nameSchema, platform, ok: z.boolean(), features, boot: z.string().max(64).optional() })
export const pairReplySchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('wait') }),
  z.object({ t: z.literal('no') }),
  z.object({ t: z.literal('yes'), key: key32, sig: proof, code: proof, name: nameSchema, platform }),
])

// ---------- messages ----------

const shade = color.catch('#8a8fa3')
const look = z.object({ skin: shade, hair: shade, hairStyle: z.number().int().min(0).max(100).catch(0), shirt: shade, pants: shade, shoes: shade })

const subagent = z.object({
  id,
  description: text(L.activity),
  startedAt: time,
  background: z.boolean(),
  member: text(80).optional(),
  activity: text(L.activity).optional(),
  lastTool: text(80).optional(),
})

const squadStep = z.object({
  current: count,
  total: count,
  label: text(200),
  status: text(40),
  type: z.enum(['agent', 'checkpoint']).optional(),
  agent: text(80).optional(),
})

const STATUSES = ['starting', 'working', 'waiting', 'done', 'idle', 'error', 'stopped'] as const satisfies readonly AgentStatus[]

const agent = z.object({
  id,
  name: label(80, 'Agente'),
  source: z.enum(['office', 'terminal']),
  cwd: id,
  project: id,
  permissionMode: z.enum(PERMISSION_MODES as [string, ...string[]]),
  status: z.enum(STATUSES),
  activity: text(L.activity),
  desk: z.number().int().min(0).max(10_000),
  look,
  costUsd: z.literal(0),
  createdAt: time,
  model: text(80).optional(),
  effort: z.enum(EFFORT_LEVELS as [EffortLevel, ...EffortLevel[]]).optional(),
  context: z.object({ used: z.number().finite().min(0), max: z.number().finite().min(0), percent: z.number().finite().min(0).max(10_000) }).optional(),
  role: z.literal('orchestrator').optional(),
  squad: text(80).optional(),
  squadStep: squadStep.optional(),
  subagents: z.array(subagent).max(L.subagents).optional(),
})

const floor = z.object({
  id,
  name: label(80, 'Andar'),
  // A picture that is too big is left out; the floor still comes.
  logo: z
    .string()
    .max(MAX_LOGO_CHARS)
    .regex(LOGO_RE)
    .transform((s) => (saneLogo(s) ? s : undefined))
    .optional(),
  brandColor: color.optional(),
  uniform: z.boolean().optional(),
})

const squad = z.object({
  code: text(80),
  name: text(120),
  icon: text(40),
  description: z.literal(''),
  cwd: id,
  members: z.array(z.object({ id: text(80), name: text(80), icon: text(40), title: text(200), execution: z.enum(['subagent', 'inline']), sector: text(80) })).max(100),
  steps: z.array(z.object({ id: text(80), name: text(200), type: z.enum(['agent', 'checkpoint']), agent: text(80).optional() })).max(200),
})

/** Its text decides something, so nothing is taken out of it: what does not show was marked over there, and is marked again on screen. */
const ask = z.object({
  toolName: text(200),
  detail: z.string().max(F.detail),
  cut: z.boolean().optional(),
  questions: z
    .array(z.object({ question: z.string().max(2_000), header: text(80), multiSelect: z.boolean(), options: z.array(z.object({ label: z.string().max(500), description: text(1_000) })).max(20) }))
    .max(10)
    .optional(),
  plan: z.string().max(F.plan).optional(),
  reason: page(2_000).optional(),
  context: text(300).optional(),
  subagent: text(200).optional(),
})
const request = z.object({ id, agentId: id, kind: z.enum(['tool', 'question', 'plan']), title: text(L.title), createdAt: time, ask: ask.optional() })
const sha = z.string().regex(/^[0-9a-f]{4,64}$/i)
const result = z.object({
  id,
  agentId: id,
  text: page(L.result),
  isError: z.boolean(),
  createdAt: time,
  changes: z.object({ count, committed: sha.optional(), discarded: z.boolean().optional() }).optional(),
})

/** Unknown fields are dropped, so what a newer version adds never reaches the page unseen. */
export const patchSchema = z.object({
  full: z.boolean().optional(),
  floors: z.array(floor).max(L.floors).optional(),
  squads: z.array(squad).max(L.squads).optional(),
  agents: z.array(agent).max(L.agents).optional(),
  gone: z.array(id).max(L.agents).optional(),
  requests: z.array(request).max(L.items).optional(),
  results: z.array(result).max(L.items).optional(),
  level: z.enum(['off', 'view', 'talk', 'command']).optional(),
  closed: z.array(id).max(L.agents).optional(),
})

const presence = z.object({ floor: id, x: z.number().min(0).max(100), z: z.number().min(0).max(100), angle: z.number().min(-7).max(7), name: label(L.name, 'Visita'), look })

const entry = z.object({
  id,
  t: time,
  kind: z.enum(['user', 'assistant', 'thinking', 'tool', 'tool_result', 'system', 'error', 'result', 'decision']),
  text: page(F.logText),
  tool: text(200).optional(),
  isError: z.boolean().optional(),
  attachments: z.array(z.object({ name: text(200), kind: z.enum(['image', 'pdf', 'text', 'file']), size: z.number().min(0) })).max(20).optional(),
})
const logNews = z.object({ agentId: id, full: z.boolean().optional(), entries: z.array(entry).max(F.log) })

// ---------- orders ----------

const callId = z.string().uuid()
/** Only the content travels: a path would make this computer read its own disk for someone else. */
const file = z.strictObject({ name: z.string().max(1_000), mime: z.string().max(200).optional(), dataBase64: z.string().min(1).max(Math.ceil((F.bytes * 4) / 3) + 16) })
const args = {
  send: z.strictObject({ agentId: id, text: z.string().max(F.message), files: z.array(file).max(F.files).optional() }),
  interrupt: z.strictObject({ agentId: id }),
  ack: z.strictObject({ resultId: id }),
  result: z.strictObject({ resultId: id }),
  hire: z.strictObject({
    floor: id,
    name: z.string().max(200),
    task: z.string().max(F.task),
    model: z.string().max(80).optional(),
    effort: z.enum(EFFORT_LEVELS as [EffortLevel, ...EffortLevel[]]).optional(),
    permissionMode: z.enum(FAR_MODES),
  }),
  respond: z.strictObject({
    requestId: id,
    behavior: z.enum(['allow', 'deny']),
    message: z.string().max(10_000).optional(),
    answers: z.record(z.string().max(2_000), z.string().max(10_000)).refine((a) => Object.keys(a).length <= 10).optional(),
  }),
  compact: z.strictObject({ agentId: id }),
  clear: z.strictObject({ agentId: id }),
  diff: z.strictObject({ resultId: id, path: changedPathSchema }),
  commit: z.strictObject({ resultId: id, message: commitMessageSchema }),
  fire: z.strictObject({ agentId: id }),
} satisfies { [M in FarMethod]: z.ZodType }

/** An order from the page or from the line: the same shape on both. */
export const farCallSchema = z.discriminatedUnion(
  'method',
  (Object.keys(args) as FarMethod[]).map((m) => z.strictObject({ method: z.literal(m), args: args[m] })) as never,
) as unknown as z.ZodType<FarCall>

/** What the answer to each order may look like. Its text is shown as text, never run. */
export const farReplySchemas: { [M in FarMethod]: z.ZodType<FarReply[M]> } = {
  send: z.null(),
  interrupt: z.null(),
  ack: z.null(),
  result: z.object({
    text: page(F.text),
    isError: z.boolean(),
    changes: z
      .object({
        git: z.boolean(),
        files: z.array(z.object({ path: changedPathSchema, status: z.enum(['added', 'modified', 'deleted']), added: count.optional(), removed: count.optional(), binary: z.boolean().optional() })).max(F.changed),
        total: count,
        branch: text(300).optional(),
        committed: sha.optional(),
        discarded: z.boolean().optional(),
      })
      .optional(),
  }),
  hire: z.object({ agentId: id, name: label(80, 'Agente') }),
  respond: z.null(),
  compact: z.null(),
  clear: z.null(),
  diff: z.object({ text: z.string().max(F.text) }),
  commit: z.object({ sha }),
  fire: z.object({ note: text(1_000).optional() }),
}

// ---------- what each side may say ----------

/** The guest: that it is there, where its player stands, whose log it reads, and orders. The level is checked for each order. */
export const guestMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ready') }),
  z.object({ t: z.literal('ping') }),
  z.object({ t: z.literal('me'), at: presence.nullable() as unknown as z.ZodType<RemotePresence | null> }),
  z.object({ t: z.literal('watch'), agentId: id.nullable() }),
  z.object({ t: z.literal('call'), id: callId, call: farCallSchema }),
])

export const hostMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('patch'), patch: patchSchema as unknown as z.ZodType<RemotePatch> }),
  z.object({ t: z.literal('ping') }),
  // `gone`: this pairing was undone or shows nothing any more. Without it, the office is only closing or paused.
  z.object({ t: z.literal('bye'), gone: z.boolean().optional() }),
  z.object({ t: z.literal('me'), at: presence.nullable() as unknown as z.ZodType<RemotePresence | null> }),
  z.object({ t: z.literal('log'), log: logNews as unknown as z.ZodType<RemoteLog> }),
  // `value` is read again by the schema of the order it answers.
  z.object({ t: z.literal('reply'), id: callId, ok: z.literal(true), value: z.unknown() }),
  z.object({ t: z.literal('refusal'), id: callId, error: text(1_000) }),
])
