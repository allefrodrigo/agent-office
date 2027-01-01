import type { BrowserWindow } from 'electron'
import type { Actor, AgentBrain, OfficeEvent, SquadInfo } from '@shared/types'
import type { Accounts } from '../accounts'
import type { Backstage } from '../backstage'
import type { ToolsDesk } from '../backstage/tools'
import type { AgentManager } from '../agents'
import type { BotRunner } from '../bots/runner'
import type { BotStore } from '../bots/store'
import type { Bridge } from '../bridge'
import type { Caffeine } from '../caffeine'
import type { CrmStore } from '../crm/store'
import type { TicketDesk } from '../delegate'
import type { CostBook } from '../ledger'
import type { MacJobs } from '../mac-jobs'
import type { MeetingStore } from '../meetings/store'
import type { MobileDesk } from '../mobile'
import type { QuitFlow } from '../quit'
import type { RemoteDesk } from '../remote'
import type { RoutineScheduler } from '../routines'
import type { StatsReader } from '../stats'
import type { Store } from '../store'
import type { SystemMonitor } from '../system'
import type { TicketBoard } from '../tickets'
import type { UsageMonitor } from '../usage'
import { idSchema, parse } from '../validate'

/** What the IPC handlers (ipc/*.ts) share; built once in index.ts when the app is ready. */
export interface IpcContext {
  /** The office window right now (null while closed on macOS). */
  win(): BrowserWindow | null
  store: Store
  manager: AgentManager
  board: TicketBoard
  book: CostBook
  desk: TicketDesk
  routines: RoutineScheduler
  /** Sala de reunião: the index and each meeting's folder. */
  meetings: MeetingStore
  /** Café corner: keeps the screen awake. */
  caffeine: Caffeine
  /** Leaving on purpose: asks, waits or interrupts. */
  quit: QuitFlow
  macJobs: MacJobs
  bridge: Bridge
  usage: UsageMonitor
  accounts: Accounts
  system: SystemMonitor
  stats: StatsReader
  /** Bastidores: background processes of the agents. */
  backstage: Backstage
  /** Bastidores: MCP servers, skills and plugins. */
  tools: ToolsDesk
  /** Chat dos bots: bots.json, the threads and memories. */
  botStore: BotStore
  /** Chat dos bots: takes each bot to its agent and the agent's work to the thread. */
  bots: BotRunner
  /** A bot was deleted: its routines and event automations go too. */
  botDeleted?(botId: string): void
  /** Sala de CRM: crm.json (customers, deals, payments, recurrences and the rules). */
  crmStore: CrmStore
  broadcast(e: OfficeEvent): void
  updateBadge(): void
  nameOf(agentId: string): string
  player(): Actor
  defaultBrain(): AgentBrain
  /** Squads of the project floors, as last read. */
  squads(): SquadInfo[]
  /** Reads the squads again (the floors changed) and returns them. */
  rereadSquads(): SquadInfo[]
  onBattery(): boolean
  /** Escritórios pareados. */
  remote: RemoteDesk
  /** Celular: the office on the player's phone. */
  mobile: MobileDesk
}

// Every argument from the renderer passes through validate.ts first.

export const id = (raw: unknown) => parse(idSchema, raw, 'ID inválido.')
export const ticketId = (raw: unknown) => parse(idSchema, raw, 'Esse ticket não existe mais.')
