import type { AttachmentInput, ChangedFile, EffortLevel, OfficePermissionMode, RemoteLevel } from './types'

// Escritórios pareados: the orders one office may give another. This list is the whole of it, apart
// from OfficeAPI, so a new function of the app never becomes remote by accident (a test locks it).

/** Newest thing this version can say on the line. 1 = only looks (0.5.2-beta.3 and before). */
export const FEATURES = 2

/** Never "Sem pedir nada" from afar. */
export const FAR_MODES = ['default', 'acceptEdits', 'auto', 'plan'] as const satisfies readonly OfficePermissionMode[]
export type FarMode = (typeof FAR_MODES)[number]

export interface FarArgs {
  send: { agentId: string; text: string; files?: AttachmentInput[] }
  interrupt: { agentId: string }
  /** "Recebido": the result leaves the screen on both sides. */
  ack: { resultId: string }
  /** The whole text of a result and the files it changed. */
  result: { resultId: string }
  /** Without a task, the agent waits for the first message. The folder is always the floor's own. */
  hire: { floor: string; name: string; task: string; model?: string; effort?: EffortLevel; permissionMode: FarMode }
  /** Never "Sempre permitir" from afar. */
  respond: { requestId: string; behavior: 'allow' | 'deny'; message?: string; answers?: Record<string, string> }
  compact: { agentId: string }
  clear: { agentId: string }
  diff: { resultId: string; path: string }
  commit: { resultId: string; message: string }
  /** Its isolated copy only goes with it when nothing would be lost. */
  fire: { agentId: string }
}

export interface FarFiles {
  git: boolean
  files: Pick<ChangedFile, 'path' | 'status' | 'added' | 'removed' | 'binary'>[]
  total: number
  branch?: string
  committed?: string
  discarded?: boolean
}

export interface FarReply {
  send: null
  interrupt: null
  ack: null
  result: { text: string; isError: boolean; changes?: FarFiles }
  hire: { agentId: string; name: string }
  respond: null
  compact: null
  clear: null
  diff: { text: string }
  commit: { sha: string }
  fire: { note?: string }
}

export type FarMethod = keyof FarArgs
export type FarCall = { [M in FarMethod]: { method: M; args: FarArgs[M] } }[FarMethod]

/** The level each order takes. */
export const FAR_LEVEL: Record<FarMethod, 'talk' | 'command'> = {
  send: 'talk',
  interrupt: 'talk',
  ack: 'talk',
  result: 'talk',
  hire: 'command',
  respond: 'command',
  compact: 'command',
  clear: 'command',
  diff: 'command',
  commit: 'command',
  fire: 'command',
}

const RANK: Record<RemoteLevel, number> = { off: 0, view: 1, talk: 2, command: 3 }

export const allows = (level: RemoteLevel, needs: RemoteLevel): boolean => RANK[level] >= RANK[needs]

export const FAR_LIMITS = {
  message: 100_000,
  task: 100_000,
  name: 40,
  commit: 2_000,
  path: 4_096,
  files: 10,
  /** All the files of a message together, before base64. */
  bytes: 8 * 1024 * 1024,
  /** What a request asks: past this it is cut, and can only be denied. */
  detail: 20_000,
  plan: 40_000,
  /** Lines of a request, and of a diff on the page. */
  lines: 2_000,
  text: 200_000,
  log: 300,
  logText: 8_000,
  changed: 500,
} as const
