import { z } from 'zod'
import { EFFORT_LEVELS, type AgentStatus, type EffortLevel, type RemotePatch } from '@shared/types'
import { REMOTE_LIMITS as L } from '@shared/remote'
import { LOGO_RE, MAX_LOGO_CHARS, PERMISSION_MODES } from '../validate'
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

export const guestAuthSchema = z.object({ key: key32, sig: proof, name: nameSchema, platform })
export const pairAuthSchema = guestAuthSchema.extend({ code: proof, port: z.number().int().min(1).max(65_535), share: z.boolean() })
export const hostAuthSchema = z.object({ key: key32, sig: proof, name: nameSchema, platform, ok: z.boolean() })
export const pairReplySchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('wait') }),
  z.object({ t: z.literal('no') }),
  z.object({ t: z.literal('yes'), key: key32, sig: proof, code: proof, name: nameSchema, platform }),
])

// ---------- messages ----------

/** What a guest may say in phase 1: nothing but that it is there. */
export const guestMessageSchema = z.discriminatedUnion('t', [z.object({ t: z.literal('ready') }), z.object({ t: z.literal('ping') })])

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

const request = z.object({ id, agentId: id, kind: z.enum(['tool', 'question', 'plan']), title: text(L.title), createdAt: time })
const result = z.object({ id, agentId: id, text: page(L.result), isError: z.boolean(), createdAt: time })

/** Unknown fields are dropped, so what a newer version adds never reaches the page unseen. */
export const patchSchema = z.object({
  full: z.boolean().optional(),
  floors: z.array(floor).max(L.floors).optional(),
  squads: z.array(squad).max(L.squads).optional(),
  agents: z.array(agent).max(L.agents).optional(),
  gone: z.array(id).max(L.agents).optional(),
  requests: z.array(request).max(L.items).optional(),
  results: z.array(result).max(L.items).optional(),
})

export const hostMessageSchema = z.discriminatedUnion('t', [z.object({ t: z.literal('patch'), patch: patchSchema as unknown as z.ZodType<RemotePatch> }), z.object({ t: z.literal('ping') }), 
  // `gone`: this pairing was undone or shows nothing any more. Without it, the office is only closing or paused.
  z.object({ t: z.literal('bye'), gone: z.boolean().optional() }),
])
