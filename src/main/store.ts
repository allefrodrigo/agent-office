import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_DEFAULTS, CRM_APP_DEFAULTS, type AgentResult, type AgentSummary, type Ledger, type LogEntry, type Settings } from '@shared/types'
import { lookFromSeed } from '@shared/describe'
import { floorNameFor, mergeCreativeFloors } from '@shared/projects'
import { DEFAULT_VIDEO } from '@shared/video'
import { DEFAULT_MEETING_SETTINGS } from '@shared/meetings'
import { DEFAULT_CONTEXT_WARN_TOKENS } from '@shared/economy'
import { mainAccount } from './accounts'
import { loadTemplates } from './templates'
import type { SessionMark } from './ledger'
import { backupCopies, shapeOf } from './backups'
import { loadJson, reportLoad, writeJsonAtomic } from './fs-safe'
import { cleanChatSettings, cleanCrmAppSettings, cleanMeetings, cleanVideo } from './validate'

export interface PersistedAgent {
  summary: AgentSummary
  log: LogEntry[]
  /** False while the conversation has not begun (new or just cleared): there is nothing to resume yet. Missing = older file, assumed begun. */
  started?: boolean
}

interface Data {
  settings: Settings
  agents: PersistedAgent[]
  results: AgentResult[]
  /** The cost book. */
  ledger: Ledger
  /** Last cumulative cost seen per session, so a resumed session is not counted twice. */
  ledgerSessions: Record<string, SessionMark>
  /** Sessions that took orders from a paired computer (AgentSummary.afar), newest last: called back, they are still marked. */
  afar: string[]
}

const MAX_AFAR = 2_000

const emptyLedger = (): Ledger => ({ days: {}, agents: {}, switches: [] })

const DEFAULT_SETTINGS: Settings = {
  playerName: 'Você',
  playerLook: { ...lookFromSeed('player'), shirt: '#4a8fe0', hairStyle: 1 },
  defaultModel: '',
  defaultEffort: '',
  defaultPermissionMode: 'default',
  notifications: true,
  bridgePort: 47821,
  projects: [],
  accounts: [mainAccount()],
  defaultAccounts: [],
  ticketAutoCloseDays: 7,
  maxSubagents: 10,
  agentBudgetUsd: 0,
  dailyBudgetUsd: 0,
  freshTicketSession: true,
  freshSquadCycle: true,
  contextWarnTokens: DEFAULT_CONTEXT_WARN_TOKENS,
  coldConfirm: true,
  templates: [],
  video: DEFAULT_VIDEO,
  meetings: DEFAULT_MEETING_SETTINGS,
  chat: CHAT_DEFAULTS,
  crm: CRM_APP_DEFAULTS,
}

/** Up to v0.2 one squad folder made a single squad floor; it becomes the first project floor. */
function migrateSettings(raw: Record<string, unknown> | undefined): Settings {
  const { squadFolder, squadFloorName, ...rest } = (raw ?? {}) as Record<string, unknown>
  const settings = { ...DEFAULT_SETTINGS, ...rest } as Settings
  if (!Array.isArray(settings.projects)) settings.projects = []
  // 0.3.8-beta.3: creative floors became the studio of every floor.
  settings.projects = mergeCreativeFloors(settings.projects)
  if (!Array.isArray(settings.accounts)) settings.accounts = []
  // ~/.claude may have been removed on purpose; an office with no account at all gets it back.
  if (!settings.accounts.length) settings.accounts = [mainAccount()]
  if (!Array.isArray(settings.defaultAccounts)) settings.defaultAccounts = []
  // Older files have no Vídeo section, and up to 0.4.0-beta.15 it had the 3D view's fields (view, shadows):
  // unknown keys are dropped and a bad value falls back to the default.
  settings.video = cleanVideo(settings.video, DEFAULT_VIDEO)
  if (!('projects' in rest) && typeof squadFolder === 'string' && squadFolder) {
    const name = typeof squadFloorName === 'string' && squadFloorName.trim() ? squadFloorName.trim() : floorNameFor(squadFolder)
    settings.projects = [{ id: 'p1', name, cwd: squadFolder }]
  }
  // Templates came in v0.3.4: older files have none, and a broken one is dropped, not fatal.
  settings.templates = loadTemplates(settings.templates, settings.projects)
  // Reuniões came in v0.4: older files have no section or miss newer keys (each gets its default);
  // broken templates and recipes are dropped.
  settings.meetings = cleanMeetings(settings.meetings, DEFAULT_SETTINGS.meetings, settings.projects)
  // Chat dos bots came in v0.5: older files have no section; a bad value falls back to the default.
  settings.chat = cleanChatSettings(settings.chat, CHAT_DEFAULTS)
  // Sala de CRM came in 0.4.0-beta.7: "CRM (prévia)" is off until the player turns it on.
  settings.crm = cleanCrmAppSettings(settings.crm, CRM_APP_DEFAULTS)
  return settings
}

/** Small JSON store in the app's userData folder, written atomically and debounced. */
export class Store {
  private file: string
  private data: Data
  private timer: NodeJS.Timeout | null = null
  private dir: string
  /** Set while a restore or import replaces the files: nothing in memory may land on them. */
  private locked = false

  constructor() {
    this.dir = app.getPath('userData')
    mkdirSync(this.dir, { recursive: true })
    this.file = join(this.dir, 'office.json')
    this.data = this.load()
  }

  private load(): Data {
    // A broken office.json is moved aside and the last good copy loads instead (AO-24).
    const r = loadJson<Partial<Data>>(this.file, { valid: shapeOf('office.json'), fallbacks: backupCopies(this.dir, 'office.json') })
    reportLoad(this.file, r)
    const raw: Partial<Data> = r.status === 'ok' || r.status === 'restored' ? r.data : {}
    return {
      settings: migrateSettings(raw.settings as Record<string, unknown> | undefined),
      agents: raw.agents ?? [],
      results: raw.results ?? [],
      ledger: { ...emptyLedger(), ...raw.ledger },
      ledgerSessions: raw.ledgerSessions ?? {},
      afar: Array.isArray(raw.afar) ? raw.afar : [],
    }
  }

  get settings(): Settings {
    return this.data.settings
  }

  set settings(s: Settings) {
    this.data.settings = s
    this.save()
  }

  get agents(): PersistedAgent[] {
    return this.data.agents
  }

  set agents(a: PersistedAgent[]) {
    this.data.agents = a
    this.save()
  }

  get results(): AgentResult[] {
    return this.data.results
  }

  set results(r: AgentResult[]) {
    this.data.results = r
    this.save()
  }

  /** Mutated in place by the Ledger, which calls save(). */
  get ledger(): Ledger {
    return this.data.ledger
  }

  get ledgerSessions(): Record<string, SessionMark> {
    return this.data.ledgerSessions
  }

  isAfar(sessionId: string): boolean {
    return this.data.afar.includes(sessionId)
  }

  markAfar(sessionId: string): void {
    if (this.isAfar(sessionId)) return
    this.data.afar = [...this.data.afar, sessionId].slice(-MAX_AFAR)
    this.save()
  }

  save(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), 800)
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.locked) return
    writeJsonAtomic(this.file, this.data)
  }

  /** Writes what is pending, then stops writing for good (the app restarts next). */
  lock(): void {
    this.flush()
    this.locked = true
  }
}
