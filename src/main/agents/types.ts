import { type ChildProcess } from 'node:child_process'
import { type FSWatcher } from 'node:fs'
import { type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentSummary, LogEntry, Look, PermissionDecision, PermissionRequest, SensitiveKind } from '@shared/types'
import { type SquadDefinition } from '../squads'
import { type Snapshot } from '../git'
import { Coalescer, SubagentLogs } from '../subagent-log'

// What the parts of the AgentManager share: the agent record, the input queue and small formatters.

export const LOG_LIMIT = 400
export const PERSISTED_LOG = 150
export const DESK_COUNT = 10

/** A plain string, or content blocks when the message carries attachments. */
export type Prompt = SDKUserMessage['message']['content']

/** Async queue that feeds user messages into a streaming-input query. */
export class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null
  private closed = false

  push(content: Prompt): void {
    const msg: SDKUserMessage = { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
    if (this.waiting) {
      const w = this.waiting
      this.waiting = null
      w({ value: msg, done: false })
    } else this.items.push(msg)
  }

  close(): void {
    this.closed = true
    this.waiting?.({ value: undefined, done: true })
    this.waiting = null
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item) return Promise.resolve({ value: item, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      },
    }
  }
}

export interface Agent {
  summary: AgentSummary
  log: LogEntry[]
  input?: InputQueue
  query?: Query
  /** Session already exists on disk, so the next start must resume it. */
  started: boolean
  /** Running /compact: its result is housekeeping, not a report for the player. */
  compacting?: boolean
  /** The account ran out of plan during this turn; resetsAt in ms when known. */
  limitHit?: { resetsAt?: number }
  /** Renamed while its CLI runs, which still has the old name in its prompt: the next message says so. */
  renamed?: boolean
  /** The running CLI was started able to switch to "Sem pedir nada". */
  canBypass?: boolean
  /** Account the player picked outside the pool after a limit; used while the pool has no room. */
  borrowed?: string
  /** Orchestrators: the squad, read again from disk before each run. */
  squad?: SquadDefinition
  /** Orchestrators: watches squads/<code>/state.json. */
  watcher?: FSWatcher
  /** Demo mode: simulated, never saved. */
  demo?: boolean
  /** The task under way: the folder as it was when it started, and the files the Edit/Write tools touched. */
  /** `ready`: the snapshot finished, so the CLI may start (and runs again without waiting). */
  task?: { snapshot: Promise<Snapshot | null>; touched: Map<string, string>; ready?: boolean }
  /** run() is waiting for task.snapshot before starting the CLI; input already exists. */
  awaitingSnapshot?: boolean
  /** Logs of its subagents (AO-46), in memory only. */
  subs?: SubagentLogs
  /** Groups subagent updates into one IPC burst every ~250 ms. */
  subFlush?: Coalescer
  /** A subagent card changed since the last burst: send the summary again. */
  subDirty?: boolean
  /** Background shells, monitors and helpers of the running CLI (background_tasks_changed). */
  bg?: Map<string, BgTask>
  /** Commands of the last Bash and Monitor calls, by tool_use id, to name the task each one starts. */
  bgCommands?: Map<string, string>
  /** What the running CLI loaded (its init message). */
  init?: AgentInit
  /** A "!" command the player is running in this agent's folder. */
  shell?: ChildProcess
  /** "!" commands and their output, sent along with the player's next message. */
  shellNotes?: string[]
}

/** A background task of an office agent's CLI. */
export interface BgTask {
  id: string
  /** The CLI's task_type: local_bash, monitor…, local_agent, local_workflow. */
  type: string
  description: string
  command?: string
  startedAt: number
}

export interface AgentInit {
  skills: string[]
  plugins: { name: string; path: string }[]
  mcp: { name: string; status: string; source?: string }[]
}

/** Tools whose file_path the card lists when the folder has no git. */
export const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

export interface Pending {
  request: PermissionRequest
  resolve: (d: PermissionDecision) => void
}

// ---------- Chat dos bots (docs/prd/chat-de-bots.md) ----------

/** Who a bot's agent is: the BotRunner calls it into the office with the bot's id, name and look. */
export interface BotIdentity {
  bot: string
  name: string
  look: Look
}

/** An agent that left and comes back as itself: same id, so its spend and history go on. */
export interface ReturningAgent {
  id: string
  name: string
  look?: Look
  spentUsd?: number
}

/**
 * A request answered or dropped, with what was decided: the manager emits it as 'decision'
 * (permission:resolved, sent to the renderer, does not carry the decision).
 */
export interface DecisionNote {
  request: PermissionRequest
  decision: PermissionDecision
  /** Dropped without an answer (interrupted, fired, cleared, aborted by the CLI). */
  cancelled?: boolean
}

/**
 * What the Chat plugs into the manager for agents with `summary.bot` (BotRunner.hooks()).
 * Read on every use, so an edited bot counts from the next call.
 */
export interface BotHooks {
  /** Appended to the system prompt after the office's own text. */
  prompt(summary: AgentSummary): string | undefined
  /** Kinds held for a yes (the guard); undefined = all of them. */
  askBefore(summary: AgentSummary): readonly SensitiveKind[] | undefined
  /** MCP servers the bot sees: 'all', or a list (office is always on). */
  apps(summary: AgentSummary): 'all' | string[]
  /** The result goes to the thread only: no report card walks to the player. */
  quietResult(summary: AgentSummary): boolean
}

/** Sent after moving to another account, so the agent picks up the interrupted turn. */
export const CONTINUE_PROMPT =
  'Continue de onde parou. A conta anterior atingiu o limite do plano no meio da tarefa; esta é outra conta, com o mesmo histórico.'

/** Rate limit resets come in seconds. */
export function toMs(t: number | undefined): number | undefined {
  if (!t) return undefined
  return t < 1e12 ? t * 1000 : t
}

/** 14:30 */
export function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

/** $0.42 */
export function usd(n: number): string {
  return `$${n.toFixed(2)}`
}

export function kTokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}
