// What crosses the IPC bridge: the full state, the events and window.office.

import type { AccountStatus, PlanUsage } from './accounts'
import type { BgProcess, ToolsView } from './backstage'
import type { GithubRepo, GithubView, MachineView } from './machine'
import type { AgentBrain, AgentEdit, AgentSummary, AgentTemplate, CalledBack, HireRequest, HistoryEntry, OfficePermissionMode, ResultChanges, SessionEntry, WorktreeFloor } from './agents'
import type { AgentResult, AttachmentInput, LogEntry, PermissionDecision, PermissionRequest } from './conversation'
import type { Ledger, LedgerQuery, LedgerToday } from './ledger'
import type { AppInfo, BridgeStatus, CaffeineMode, QuitWait, Settings, UpdateInstallResult, UpdateStatus } from './settings'
import type { SquadInfo } from './squads'
import type { MacJob, Routine, RoutineDraft } from './routines'
import type { ClaudeStats } from './stats'
import type { ComputerEntry, ComputerFeed, ComputerFile } from './computer'
import type { CodexUsage, CreativeJob, CreativeJobResult, CreativeStatus, ElevenVoice, Flow } from '../creative'
import type { FlowTab, LibraryItem } from '../creative-library'
import type { BrandKit, RefItem } from '../social'
import type { Dictation } from '../voice'
import type {
  Meeting,
  MeetingAskInput,
  MeetingAskResult,
  MeetingAudioChunk,
  MeetingCreateInput,
  MeetingDetail,
  MeetingDoctorInfo,
  MeetingEnhanceResult,
  MeetingEvent,
  MeetingRecipe,
  MeetingSettings,
  MeetingStartResult,
  MeetingTemplate,
  MeetingTemplatesInfo,
  MeetingTicketInput,
  MeetingTicketResult,
  AtaBlock,
  WhisperModelsInfo,
} from './meetings'
import type { PairingOffer, PeerPatch, RemoteLog, RemoteOffice, RemotePatch, RemotePresence, RemoteState, TailnetDevice } from './remote'
import type { MobileOffer, MobileState } from './mobile'
import type { FarArgs, FarMethod, FarReply } from '../remote-calls'
import type { DelegateTarget, Ticket, TicketDraft, TicketPatch, TicketStatus } from './tickets'
import type { AutomationDraft, Bot, BotDraft, BotEventTrigger, BotSpend, BotTriggerDraft, Channel, ChannelDraft, ThreadHit, ThreadItem, ThreadPage } from './bots'
import type {
  ConversationItem,
  ConversationPage,
  ConversationSummary,
  CrmConnection,
  CrmQr,
  CrmSendInput,
  CrmServerAction,
  CrmServerStatus,
  CrmWhatsappDraft,
  CrmWhatsappInfo,
  Draft,
  DraftAction,
  CrmCsvKind,
  CrmData,
  CrmDelta,
  CrmHit,
  CrmSettings,
  Customer,
  CustomerDraft,
  CustomerImportPreview,
  CustomerImportResult,
  Deal,
  DealDraft,
  ImportChoice,
  Payment,
  PaymentDraft,
  Pipeline,
  Recurrence,
  RecurrenceDraft,
} from './crm'

/** CPU (% of the whole machine) and memory (bytes), as in Activity Monitor. */
export interface SystemStats {
  cpu: number
  memUsed: number
  memTotal: number
  /** This app (the office itself). */
  app: { cpu: number; mem: number }
  /**
   * Claude Code processes: office agents and terminal sessions. On Windows the
   * Claude Desktop app (also claude.exe) is left out. cpu is null until two
   * samples exist, or where it cannot be measured.
   */
  claude: { count: number; cpu: number | null; mem: number }
}

/** How "Open in terminal" opened the session (set only when ok). */
export type TerminalVia = 'terminal-app' | 'windows-terminal' | 'console'

export interface OpenTerminalResult {
  ok: boolean
  /** Error for the user (pt-BR) when ok is false. */
  message?: string
  via?: TerminalVia
}

export interface OfficeState {
  agents: AgentSummary[]
  permissions: PermissionRequest[]
  results: AgentResult[]
  tickets: Ticket[]
  bridge: BridgeStatus
  settings: Settings
  platform: string
  /** One per account, in Settings.accounts order. */
  usage: PlanUsage[]
  accounts: AccountStatus[]
  system: SystemStats | null
  /** Squads of every project floor; each one's cwd is its project folder. */
  squads: SquadInfo[]
  /** Today's spend per folder, from the cost book. */
  ledgerToday: LedgerToday
  /** Data files found corrupt at startup (restored from a backup, or started over). */
  dataNotices: DataNotice[]
  /** The Mac (or PC) runs on battery now; the scene may switch to Economia. */
  onBattery: boolean
  /** Background processes of the agents, as last scanned (Bastidores). */
  backstage: BgProcess[]
  /** Scheduled tasks, shown on the routines board of every floor. */
  routines: Routine[]
  /** Jobs the Mac schedules itself (launchd), shown beside the routines. Empty off macOS. */
  macJobs: MacJob[]
  /** The café corner holds the screen awake right now. */
  caffeineAwake: boolean
  /** Escritórios pareados: the paired computers and how each connection is going. */
  remote: RemoteState
  /** Celular: on or off, the address and the phones. Never the code. */
  mobile: MobileState
  /** What each paired computer shows, by Peer.id; every id already carries the computer. */
  offices: Record<string, RemoteOffice>
  /** Where the player of each paired computer is, by Peer.id. */
  visitors: Record<string, RemotePresence>
  /** AGENT_OFFICE_TOUR=1: the guided tour opens even if the player has seen it. */
  forceTour?: boolean
  /** AGENT_OFFICE_DEMO=1|crm: the CRM shows with its demo data even with "CRM (prévia)" off (nothing is saved). */
  forceCrm?: boolean
}

/** A data file that did not parse: what happened, for the warning in the renderer. */
export interface DataNotice {
  id: string
  at: number
  /** office.json, tickets.json or tickets-closed.json */
  file: string
  /** restored = a backup loaded; lost = no good copy, started over. */
  kind: 'restored' | 'lost'
  text: string
  /** Where the corrupt file was kept. */
  path: string
}

/** A copy of the data in userData/backups/. */
export interface BackupEntry {
  /** Folder name: AAAA-MM-DD (daily) or antes-<timestamp> (before a restore or import). */
  id: string
  kind: 'daily' | 'snapshot'
  at: number
  /** Bytes, all files together. */
  size: number
  files: string[]
}

export type OfficeEvent =
  | { type: 'agent:upsert'; agent: AgentSummary }
  | { type: 'agent:removed'; agentId: string }
  | { type: 'agent:log'; agentId: string; entry: LogEntry }
  /** New log entries of the agent's subagents, grouped: one event per agent every ~250 ms at most. */
  | { type: 'agent:sublog'; agentId: string; logs: { subId: string; entries: LogEntry[] }[] }
  | { type: 'permission:new'; request: PermissionRequest }
  | { type: 'permission:resolved'; requestId: string; agentId: string }
  | { type: 'result:new'; result: AgentResult }
  | { type: 'result:acked'; resultId: string; agentId: string }
  /** The changed files of a result were worked out, or changed (committed, discarded). */
  | { type: 'result:changes'; resultId: string; agentId: string; changes: ResultChanges }
  | { type: 'bridge:status'; status: BridgeStatus }
  | { type: 'settings'; settings: Settings }
  | { type: 'usage'; usage: PlanUsage[] }
  | { type: 'accounts'; accounts: AccountStatus[] }
  | { type: 'system'; system: SystemStats }
  /** One session messaged another; toId is null when the recipient is not in the office. */
  | { type: 'agent:chat'; fromId: string; toId: string | null; text: string }
  | { type: 'ticket:upsert'; ticket: Ticket }
  | { type: 'ticket:removed'; ticketId: string }
  | { type: 'squads'; squads: SquadInfo[] }
  /** A squad member (subagent) finished; failures carry what went wrong. */
  | { type: 'member:ended'; agentId: string; taskId: string; member: string; status: 'completed' | 'failed' | 'stopped'; summary?: string }
  /** The cost book changed, or a new local day began (then costByCwd starts empty). */
  | { type: 'ledger:today'; today: LedgerToday }
  /** Claude Code statistics were read again from disk. */
  | { type: 'stats'; stats: ClaudeStats }
  /** The player clicked a system notification: open the card of that request or result now. */
  | { type: 'notice:open'; agentId: string; itemId: string }
  /** Modo mini: where the floor and the Dock are, in the pet window's own coordinates. */
  | { type: 'pet:geometry'; geometry: PetGeometry }
  /** A data file was found corrupt after startup (the closed tickets load on first use). */
  | { type: 'data:notice'; notice: DataNotice }
  | { type: 'update'; update: UpdateStatus }
  /** The charger was plugged in or pulled out. */
  | { type: 'power'; onBattery: boolean }
  | { type: 'backstage'; processes: BgProcess[] }
  /** A routine changed, ran or finished: the whole list. */
  | { type: 'routines'; routines: Routine[] }
  /** The Mac's own scheduled jobs changed (read every minute). */
  | { type: 'macJobs'; jobs: MacJob[] }
  /** The café corner took or let go of the screen. */
  | { type: 'caffeine'; awake: boolean }
  /** Waiting for the agents before quitting; null = not leaving (any more). */
  | { type: 'quit'; wait: QuitWait | null }
  /** Estúdio criativo: what a running node is doing now. */
  | { type: 'creative:progress'; jobId: string; text: string }
  /** `codex login` printed its sign-in link (the browser may not have opened). */
  | { type: 'creative:login-url'; url: string }
  /** Codex plan limits were read again (after a Codex run or on request). */
  | { type: 'creative:usage'; usage: CodexUsage }
  /**
   * Sala de reunião: meeting:upsert (the index entry changed), meeting:segment (a new line of the
   * transcript), meeting:progress (whisper queue, or stage 'ata' with the step of the ata) and
   * meeting:warning (system audio, echo, delay, idle, autostop, ata, audio).
   */
  | MeetingEvent
  /** A meeting and its folder were deleted. */
  | { type: 'meeting:removed'; meetingId: string }
  /** The menu bar icon's "Abrir a sala" (RN-08): open the meeting room of that floor now. */
  | { type: 'meeting:open'; floor: string; meetingId: string }
  /** Chat dos bots: the bots changed (saved, ran, read): the whole list. */
  | { type: 'bots'; bots: Bot[] }
  /** A thread item was added or updated (same id = update). threadId is a Bot.id or a Channel.id. */
  | { type: 'bot:item'; threadId: string; item: ThreadItem }
  /** Chat dos bots, phase 3: the channels changed. */
  | { type: 'channels'; channels: Channel[] }
  /** Chat dos bots, phase 2: the event triggers changed. */
  | { type: 'botTriggers'; triggers: BotEventTrigger[] }
  /** A system notification of a bot was clicked: open the Chat on that thread. */
  | { type: 'bot:open'; threadId: string }
  /** Sala de CRM: what changed in crm.json (items in place, ids removed, the rules, or reload everything). */
  | { type: 'crm'; delta: CrmDelta }
  /** Sala de CRM, phase 2: a conversation item was added or updated (same id = update). */
  | { type: 'crm:item'; customerId: string; item: ConversationItem }
  /** Sala de CRM, phase 2: the WhatsApp link changed. */
  | { type: 'crm:connection'; connection: CrmConnection }
  /** Sala de CRM, phase 2: a row of the Conversas list changed (new message, read, waiting). */
  | { type: 'crm:summary'; summary: ConversationSummary }
  /** Sala de CRM, phase 2: the local Evolution server (Docker, Colima) changed after an action. */
  | { type: 'crm:server'; status: CrmServerStatus }
  /** Escritórios pareados: a pairing, a connection or this computer's Tailscale changed. */
  | { type: 'remote'; remote: RemoteState }
  /** Escritórios pareados: what changed in the office of a paired computer. null = nothing to show any more. */
  | { type: 'remote:office'; peerId: string; patch: RemotePatch | null }
  /** Escritórios pareados: the log of the agent whose window is open (its id carries the computer). */
  | { type: 'remote:log'; log: RemoteLog }
  /** Escritórios pareados: where the player of a paired computer is. null = on no floor of this screen. */
  | { type: 'remote:presence'; peerId: string; presence: RemotePresence | null }
  /** Escritórios pareados: a paired computer did something here; the line for the player. */
  | { type: 'remote:did'; peerId: string; text: string }
  /** Celular: turned on or off, published, or a phone came, left or was forgotten. */
  | { type: 'mobile'; mobile: MobileState }

/** window.onerror / unhandledrejection, as the page reports them to the log. */
export interface RendererError {
  kind: 'error' | 'rejection'
  message: string
  source?: string
  stack?: string
}

export interface OfficeAPI {
  // ---------- Celular ----------
  mobileState(): Promise<MobileState>
  /** "Ativar mobile": publishes the office for the player's phones, or takes it down. */
  mobileEnable(on: boolean): Promise<MobileState>
  /** A new QR code; the one before stops working. */
  mobileOffer(): Promise<MobileOffer>
  mobileCancelOffer(): Promise<void>
  /** The phone leaves now and needs a new code to come back. */
  mobileForget(id: string): Promise<void>
  // ---------- Escritórios pareados ----------
  /** Reads Tailscale again and returns the pairings. */
  remoteState(): Promise<RemoteState>
  /** The player's other computers on the tailnet. */
  remoteDevices(): Promise<TailnetDevice[]>
  /** "Aceitar um computador": opens the door for a few minutes, with a one-time code. */
  remoteOffer(): Promise<PairingOffer>
  /** Closes it. Also the "no" to whoever is waiting. */
  remoteCancelOffer(): Promise<void>
  /** The "yes" to whoever typed the code, and the floors it may see. `watch` = its own floors, if it offered any, show up here. */
  remoteAccept(floors: string[], watch: boolean): Promise<void>
  /** "Conectar a um computador": resolves once the other side said yes. `share` = floors of this office it may see. */
  remotePair(address: string, code: string, share: string[]): Promise<void>
  remoteUpdatePeer(id: string, patch: PeerPatch): Promise<void>
  /** Undoes the pairing: an open connection drops now. */
  remoteForget(id: string): Promise<void>
  remotePause(on: boolean): Promise<void>
  remoteRename(name: string): Promise<void>
  /** Tries the computers that are not connected again, now. */
  remoteRetry(): Promise<void>
  /** An order for another office; its ids carry the computer. The other side checks everything again. */
  farCall<M extends FarMethod>(method: M, args: FarArgs[M]): Promise<FarReply[M]>
  /** The agent whose log this window follows; null = none. The log comes as `remote:log`. */
  farWatch(agentId: string | null): void
  /** Where the player stands, for the paired computers; null = nowhere they could see. */
  presence(at: Omit<RemotePresence, 'name' | 'look'> | null): void
  getState(): Promise<OfficeState>
  getLog(agentId: string): Promise<LogEntry[]>
  /** The log of one subagent of the agent (running or recently ended); [] when unknown. */
  getSubagentLog(agentId: string, subId: string): Promise<LogEntry[]>
  hire(req: HireRequest): Promise<AgentSummary>
  /** A new agent in this folder with no task yet; it waits for your first message. */
  summon(cwd: string, permissionMode: OfficePermissionMode, brain?: AgentBrain, worktree?: boolean): Promise<AgentSummary>
  send(agentId: string, text: string, attachments?: AttachmentInput[]): Promise<void>
  /** Disk path of a picked or dropped file; '' for pasted data. */
  pathForFile(file: File): string
  interrupt(agentId: string): Promise<void>
  /** Summarizes the conversation so far (/compact) to free up context. */
  compact(agentId: string): Promise<void>
  /**
   * A second agent like this one (folder, model, permissions, memory size), ready for its first message; the
   * original goes on working. `conversation` copies the conversation so far. A bot's copy is a new bot of the Chat.
   */
  duplicateAgent(agentId: string, conversation: boolean): Promise<AgentSummary>
  /** Everyone who already worked here, newest first. */
  agentHistory(): Promise<HistoryEntry[]>
  /** Brings someone of the history back to the office. */
  callBack(kind: HistoryEntry['kind'], id: string): Promise<CalledBack>
  /** Renames an office agent or changes its model, permissions or session size; the conversation goes on. */
  editAgent(agentId: string, patch: AgentEdit): Promise<AgentSummary>
  /** Starts a fresh conversation with the same agent. */
  clearContext(agentId: string): Promise<void>
  /** Reads the plan limits again now. */
  refreshUsage(): Promise<PlanUsage[]>
  /** Checks the login of every account (claude auth status). */
  checkAccounts(): Promise<AccountStatus[]>
  /** A new Claude account: makes its config folder; log in next. */
  addAccount(name: string): Promise<Settings>
  /** Forgets the account (never the last one). Its config folder stays on disk. */
  removeAccount(id: string): Promise<Settings>
  /** Makes it the first account: agents run on it when nobody picked another. */
  leadAccount(id: string): Promise<Settings>
  /** Brings back ~/.claude, the terminal's login, after it was removed. */
  restoreMainAccount(): Promise<Settings>
  /** Opens a terminal running `claude auth login` for the account (macOS and Windows). */
  loginAccount(id: string): Promise<{ ok: boolean; message?: string }>
  /** Accounts of a project floor, or of everything outside the floors (null). Empty = the default. */
  setAccountPool(floorId: string | null, ids: string[]): Promise<Settings>
  /**
   * Before dismissing: an agent with a worktree asks (native dialog) whether to keep or
   * remove its copy. 'plain' = no worktree, confirm as usual; 'confirmed' = asked and ok.
   */
  prepareFire(agentId: string): Promise<'plain' | 'confirmed' | 'cancelled'>
  /** Resolves a note for the toast when the agent's worktree was kept or removed. */
  fire(agentId: string): Promise<string | void>
  /** Café corner: keep the screen awake never, while agents work, or always. */
  setCaffeine(mode: CaffeineMode): Promise<void>
  /** "Sair": asks (native dialog), then waits for the agents, interrupts them or stays. */
  quitApp(): Promise<void>
  /** On the "saindo" banner: interrupt whoever is still working and quit now. */
  quitNow(): Promise<void>
  /** On the "saindo" banner: stay. */
  cancelQuit(): Promise<void>
  /** Bastidores → Worktrees: every agent copy, by floor, with size and what removing it would lose. */
  listWorktrees(): Promise<WorktreeFloor[]>
  /** Removes one copy after a native confirmation. Null = cancelled; else a line for the toast. */
  removeWorktreeAt(root: string): Promise<string | null>
  /** Removes every copy with nothing to lose (on one floor, or all), after a native confirmation. */
  cleanWorktrees(floorId?: string): Promise<string | null>
  /** Whether the folder is inside a git repo (the worktree option starts on). */
  isGitRepo(cwd: string): Promise<boolean>
  /** Unified diff of one file listed in a result's changes. */
  resultDiff(resultId: string, path: string): Promise<string>
  /** Opens the result's folder (and a file of it) in Cursor or VS Code. False when neither is installed. */
  openResultInEditor(resultId: string, path?: string): Promise<boolean>
  /** Puts the files back as they were before the task, after a native confirmation. Null = cancelled. */
  discardResult(resultId: string): Promise<ResultChanges | null>
  /** Commits the listed files with this message. */
  commitResult(resultId: string, message: string): Promise<ResultChanges>
  /** Pushes the worktree branch and opens a PR with gh, after a native confirmation. Null = cancelled. */
  openResultPR(resultId: string, title: string): Promise<string | null>
  /** Recent Claude Code sessions (terminal and office) for the resume center. */
  listSessions(): Promise<SessionEntry[]>
  /** Brings a saved session back to the office as an agent. */
  recall(sessionId: string): Promise<AgentSummary>
  /** Opens `claude --resume` for the session in a terminal (macOS Terminal; Windows Terminal or a console window). */
  openInTerminal(sessionId: string): Promise<OpenTerminalResult>
  /** Stops the claude process behind a terminal agent. */
  closeTerminal(agentId: string): Promise<{ ok: boolean; message?: string }>
  respond(decision: PermissionDecision): Promise<void>
  ackResult(resultId: string): Promise<void>
  /** After a plan limit: carry on the same conversation on this account, even outside the agent's pool. */
  continueOn(agentId: string, accountId: string): Promise<void>
  pickFolder(defaultPath?: string): Promise<string | null>
  installBridge(): Promise<BridgeStatus>
  uninstallBridge(): Promise<BridgeStatus>
  /** `meetings` may carry only some keys: the lists (templates, recipes) stay when left out. */
  saveSettings(patch: Partial<Omit<Settings, 'meetings'>> & { meetings?: Partial<MeetingSettings> }): Promise<Settings>
  /** Configurações → Reuniões: whisper models found on this machine (file names) and its memory. */
  meetingWhisperModels(): Promise<WhisperModelsInfo>
  /** Creates (unknown id) or replaces a template; returns it as stored. */
  saveTemplate(t: AgentTemplate): Promise<AgentTemplate>
  deleteTemplate(id: string): Promise<void>
  createTicket(draft: TicketDraft): Promise<Ticket>
  updateTicket(ticketId: string, patch: TicketPatch): Promise<Ticket>
  /** Moves a ticket to a column, before `beforeId` (or to the end). */
  moveTicket(ticketId: string, status: TicketStatus, beforeId?: string): Promise<void>
  commentTicket(ticketId: string, text: string): Promise<void>
  deleteTicket(ticketId: string): Promise<void>
  /** Closes tickets in "Feito" (all of them when no ids): off the board, into the archive. Resolves how many closed. */
  closeTickets(ticketIds?: string[]): Promise<number>
  /** Closed tickets, newest first, filtered by key, title, description or tag. */
  listClosed(search?: string): Promise<Ticket[]>
  /** Brings a closed ticket back to "A fazer". */
  reopenTicket(ticketId: string): Promise<Ticket>
  /** 'me' = the player takes it; null = nobody (a ticket in "Fazendo" goes back to "A fazer"). */
  assignTicket(ticketId: string, who: 'me' | null): Promise<void>
  /** Hands the ticket to an agent: it gets the full brief and the ticket moves to "Fazendo". */
  delegateTicket(ticketId: string, target: DelegateTarget): Promise<AgentSummary>
  openExternal(url: string): Promise<void>
  revealPath(path: string): Promise<void>
  /** YouTube video ID of the current Claude FM live. */
  radioVideo(): Promise<string>
  /** Squads found in squads/<code>/squad.yaml of a folder; empty when there are none. */
  listSquads(cwd: string): Promise<SquadInfo[]>
  /** An orchestrator that runs one cycle of the squad with its own team only. */
  runSquad(cwd: string, code: string, permissionMode: OfficePermissionMode, note?: string): Promise<AgentSummary>
  /** The cost book, cut to the days and folder asked for (all of it when empty). */
  getLedger(query?: LedgerQuery): Promise<Ledger>
  /** Claude Code statistics as last read from disk (no API call). A stale copy starts a background read. */
  getStats(): Promise<ClaudeStats>
  /** Reads the new bytes of the transcripts now (disk only, no API call). */
  refreshStats(): Promise<ClaudeStats>
  /** Asks where to save (Save dialog) and writes the Markdown there. Resolves the path, or null if cancelled. */
  saveMarkdown(fileName: string, content: string): Promise<string | null>
  /** Puts text on the system clipboard (works even when the page has no focus). */
  copyText(text: string): Promise<void>
  /** Copies in userData/backups, newest first. */
  listBackups(): Promise<BackupEntry[]>
  /** Asks, saves the current state as a backup, puts the backup in place and restarts. Resolves false if the user said no. */
  restoreBackup(id: string): Promise<boolean>
  openBackupsFolder(): Promise<void>
  /** Saves everything in one file the user picks. Resolves its path, or null if cancelled. */
  exportData(): Promise<string | null>
  /** Picks an export, asks, saves the current state as a backup, replaces the data and restarts. */
  importData(): Promise<boolean>
  /** An error the page did not catch, for the app log (main keeps only short strings). */
  reportError(err: RendererError): void
  /** Opens userData/logs in the file manager. */
  openLogs(): Promise<void>
  /** Puts version, OS, Claude Code version and the last 200 log lines on the clipboard. */
  copyDiagnostics(): Promise<void>
  /** Where the auto-update stands. */
  updateStatus(): Promise<UpdateStatus>
  /** Looks for a new release now (Settings → "Verificar agora"). */
  checkForUpdates(): Promise<UpdateStatus>
  /**
   * Saves the data and restarts into the downloaded version. Without `force` it
   * refuses while agents work or permissions wait, and says how many.
   */
  installUpdate(force?: boolean): Promise<UpdateInstallResult>
  listRoutines(): Promise<Routine[]>
  /** Creates (no id) or replaces a routine; throws a message for the form when something is off. */
  saveRoutine(draft: RoutineDraft): Promise<Routine>
  deleteRoutine(id: string): Promise<void>
  /** Pause (false) or resume (true); resuming counts from now. */
  setRoutineEnabled(id: string, enabled: boolean): Promise<Routine>
  /** A paused copy, without history. */
  duplicateRoutine(id: string): Promise<Routine>
  /** One run now, outside the schedule. */
  runRoutineNow(id: string): Promise<Routine>
  /** Reads the Mac's scheduled jobs again. */
  listMacJobs(): Promise<MacJob[]>
  /** Starts a Mac job now (launchctl kickstart); launchd still owns it. */
  runMacJobNow(label: string): Promise<MacJob[]>
  /** The last lines of a Mac job's log. */
  macJobLog(label: string): Promise<string>
  /** Opens a Mac job's log in the default app. */
  openMacJobLog(label: string): Promise<void>
  /** Version, package.json fields and this machine, for the "Sobre" window. */
  appInfo(): Promise<AppInfo>
  /**
   * Hires an agent that downloads the newest release from GitHub and installs it.
   * One at a time: while it is in the office, a new call returns it instead.
   */
  selfUpdate(): Promise<AgentSummary>
  /** Stops a background process (a BgProcess id); an office agent's task stops through its CLI. */
  stopProcess(id: string): Promise<void>
  /** "Liberar RAM" and "Liberar CPU": agents idle and at work, and the open apps that weigh most. */
  machineView(): Promise<MachineView>
  /** Closes an idle agent's Claude Code; the next message resumes the conversation. False = it was busy or already asleep. */
  sleepAgent(agentId: string): Promise<boolean>
  /** Asks an open app (OpenApp.path) to quit, like ⌘Q. */
  quitOpenApp(path: string): Promise<void>
  /** GitHub repositories of the floors and of the agents' folders. */
  githubRepos(): Promise<GithubRepo[]>
  /** Open issues and PRs, kept for a minute unless `fresh`. */
  githubView(slug: string, fresh?: boolean): Promise<GithubView>
  /** The end of what a background task printed (office agents only). */
  processOutput(id: string): Promise<string>
  /** MCP servers, skills and plugins, with the last 7 days of use. */
  toolsView(): Promise<ToolsView>
  /** Turns an MCP server on or off for every office agent, now and on the next start. */
  toggleMcp(name: string, enabled: boolean): Promise<ToolsView>
  reconnectMcp(name: string): Promise<ToolsView>
  /** Writes enabledPlugins in ~/.claude/settings.json and reloads the running agents. */
  togglePlugin(id: string, enabled: boolean): Promise<ToolsView>
  /** Shows a skill's SKILL.md in the file manager. */
  revealSkill(name: string): Promise<void>
  // ---------- Estúdio criativo (creative floors) ----------
  /** Codex (login), ffmpeg and whisper on this machine. */
  creativeStatus(): Promise<CreativeStatus>
  /** `codex login` with ChatGPT; resolves with the new status when the browser flow ends. */
  codexLogin(): Promise<CreativeStatus>
  codexCancelLogin(): Promise<void>
  /** ElevenLabs: use a key file of ~/.config/elevenlabs, a pasted key (kept in the keychain), or none. */
  elevenUseFile(name: string): Promise<CreativeStatus>
  elevenStoreKey(key: string): Promise<CreativeStatus>
  elevenForget(): Promise<CreativeStatus>
  elevenVoices(): Promise<ElevenVoice[]>
  /** Codex plan limits; cached for a minute unless `force`. */
  codexUsage(force?: boolean): Promise<CodexUsage>
  codexLogout(): Promise<CreativeStatus>
  /** The default folder of a creative floor (made if missing). */
  creativeFolder(): Promise<string>
  /** File dialog for a video, images, or both ('media', always multi); [] when cancelled. */
  pickMedia(kind: 'video' | 'image' | 'media', multi?: boolean): Promise<string[]>
  /** Runs one node; progress comes as creative:progress events. */
  runCreative(job: CreativeJob): Promise<CreativeJobResult>
  cancelCreative(jobId: string): Promise<void>
  /** The floor's flows (tabs), in order; migrates the old single flow on first call. */
  listFlows(floorId: string): Promise<FlowTab[]>
  loadFlowTab(floorId: string, flowId: string): Promise<Flow | null>
  saveFlowTab(floorId: string, flowId: string, flow: Flow): Promise<void>
  /** A new tab (after `after` when given). */
  createFlow(floorId: string, name: string, flow?: Flow, after?: string): Promise<FlowTab>
  renameFlow(floorId: string, flowId: string, name: string): Promise<FlowTab[]>
  /** Moves the flow file to .criativo/fluxos/lixeira; returns the tabs left. */
  deleteFlow(floorId: string, flowId: string): Promise<FlowTab[]>
  reorderFlows(floorId: string, order: string[]): Promise<FlowTab[]>
  /** What the floor generated (images, analyses, posts, audios…), newest first. */
  listLibrary(floorId: string): Promise<LibraryItem[]>
  /** An analysis (.md) of the floor. */
  readLibraryText(floorId: string, path: string): Promise<string>
  /** The floor's brand kit (.criativo/marca.json). */
  loadBrand(floorId: string): Promise<BrandKit>
  /** Saves the kit; a logo from outside the floor is copied in. Returns the clean kit. */
  saveBrand(floorId: string, kit: BrandKit): Promise<BrandKit>
  /** Referências: creatives captured or added to the floor, newest first. */
  listRefs(floorId: string): Promise<RefItem[]>
  /**
   * Captures the ads of a page of the Meta Ads Library (@perfil, library link or ad ID) into
   * referencias/. Progress comes as creative:progress with jobId "ads:<floorId>".
   */
  captureAds(floorId: string, target: string, max: number): Promise<{ refs: RefItem[]; added: number; anunciante: string; notFound?: string }>
  cancelCapture(floorId: string): Promise<void>
  /** Files picked by hand become references (copied into referencias/manual). */
  addRefs(floorId: string, paths: string[]): Promise<RefItem[]>
  setRefTags(floorId: string, id: string, tags: string[]): Promise<RefItem[]>
  /** Out of the list; the file goes to referencias/.lixeira. */
  removeRef(floorId: string, id: string): Promise<RefItem[]>
  // ---------- Modo voz ----------
  /** macOS asks for the microphone once; false when it was refused in System Settings. True elsewhere. */
  micAccess(): Promise<boolean>
  /** Dev only: the bytes of AGENT_OFFICE_MEETING_WAV, which the meeting capture plays instead of the mic; null when unset. */
  devMeetingWav(): Promise<Uint8Array | null>
  /** A recording of the voice button (webm/opus) as text, by whisper-cli on this machine. */
  transcribe(audio: Uint8Array): Promise<Dictation>
  // ---------- Sala de reunião ----------
  /** The floor's meetings, newest first. */
  meetings(floor: string): Promise<Meeting[]>
  /** One meeting: index entry, notes, ata (blocks and Markdown), transcript and conversation. */
  meeting(id: string): Promise<MeetingDetail>
  /** A new meeting (status 'recording', not capturing yet); what is left out comes from Configurações → Reuniões. */
  meetingCreate(input: MeetingCreateInput): Promise<Meeting>
  /** Starts the whisper and the system audio; the page then sends the mic with meetingAudio. */
  meetingStart(id: string): Promise<MeetingStartResult>
  /** A PCM chunk (16 kHz mono s16le, ≤ 64 KB). false = ignored (paused, repeated seq); rejects for a wrong track or a meeting not recording. */
  meetingAudio(chunk: MeetingAudioChunk): Promise<boolean>
  meetingPause(id: string): Promise<Meeting>
  meetingResume(id: string): Promise<Meeting>
  /** Resolves once the transcript is finished (status 'ready'); the ata starts by itself when autoAta is on. */
  meetingStop(id: string): Promise<Meeting>
  /** An interrupted meeting: transcribes the audio left on disk, then goes on as a normal stop. */
  meetingRecover(id: string): Promise<Meeting>
  /** Saves notes.md (up to 200 000 characters). */
  meetingNotes(id: string, text: string): Promise<void>
  /** Writes or rewrites the ata with a template (default: the meeting's). Never rejects for a Claude failure: `error` says why. */
  meetingEnhance(id: string, template?: string): Promise<MeetingEnhanceResult>
  /** Saves the edited ata (edited blocks come as origin 'user'); ticket keys are kept from disk. */
  meetingBlocks(id: string, blocks: AtaBlock[]): Promise<MeetingEnhanceResult>
  /** Asks this meeting or the whole floor; the answer cites [r:<id>#s<n>]. */
  meetingAsk(input: MeetingAskInput): Promise<MeetingAskResult>
  /** Creates a ticket from an ata item (tag reuniao, floor folder, marked quote) and delegates it when agentId comes. */
  meetingTicket(input: MeetingTicketInput): Promise<MeetingTicketResult>
  /** Deletes the meeting's folder and index entry (not while it records). */
  meetingDelete(id: string): Promise<void>
  /** Ata templates and chat recipes that apply on the floor (built-in plus custom). */
  meetingTemplates(floor?: string): Promise<MeetingTemplatesInfo>
  /** Saves a custom template or recipe (same id replaces); returns it clean. */
  meetingSaveTemplate(kind: 'template', item: MeetingTemplate): Promise<MeetingTemplate>
  meetingSaveTemplate(kind: 'recipe', item: MeetingRecipe): Promise<MeetingRecipe>
  /** What the machine has: whisper-cli, whisper-server, model, ffmpeg, system audio, microphone. */
  meetingDoctor(): Promise<MeetingDoctorInfo>
  /** "Abrir com um agente": sends the question and the meeting id to an agent of the floor (it reads with meeting_get). */
  meetingAgent(id: string, agentId: string, question: string): Promise<{ agentId: string }>
  // ---------- Modo mini ----------
  /** Hides the office window and shows the agents on the bottom of the screen. */
  petEnter(): Promise<void>
  /** Closes the bottom strip and shows the office window again. */
  petLeave(): Promise<void>
  /** Pet window: catch the mouse (over an agent or a card) or let it through to what is behind. */
  petInteractive(on: boolean): void
  /** Pet window: take the keyboard (the panel or a card opened). */
  petFocus(): void
  /** Pet window: the last measure of the floor and the Dock (null before the first one). */
  petGeometry(): Promise<PetGeometry | null>
  // ---------- Chat dos bots (docs/prd/chat-de-bots.md) ----------
  listBots(): Promise<Bot[]>
  /** Creates (no id) or replaces a bot; throws a message for the form when something is off. */
  saveBot(draft: BotDraft): Promise<Bot>
  /** Deletes the bot, its folder (thread, memory) and its automations; its agent leaves the office. */
  deleteBot(id: string): Promise<void>
  /** A copy with no thread, no runs and its automations paused. */
  duplicateBot(id: string): Promise<Bot>
  setBotFlags(id: string, patch: { pinned?: boolean; hidden?: boolean; order?: number }): Promise<Bot>
  /** The player read the thread up to `at` (default now); 0 marks it unread. */
  markBotRead(threadId: string, at?: number): Promise<void>
  /** A page of the thread, oldest first; `before` = id of the oldest item already shown. */
  botThread(threadId: string, opts?: { before?: string; limit?: number }): Promise<ThreadPage>
  /** Searches the threads of a floor (all floors when missing); newest first. */
  searchBots(query: string, floor?: string): Promise<ThreadHit[]>
  /** The player wrote to the bot (DM). `!cmd` runs in the bot's folder like in the panel. */
  sendToBot(botId: string, text: string, attachments?: AttachmentInput[]): Promise<void>
  /** "Rodar agora": a run with the bot's job as the task. */
  runBotNow(botId: string): Promise<void>
  /** Interrupts the bot's run (the conversation stays). */
  stopBot(botId: string): Promise<void>
  /** The next message starts a fresh conversation (a notice goes into the thread). */
  newBotConversation(botId: string): Promise<void>
  /** Model and effort from the thread header; apply from the next message. */
  configureBot(botId: string, patch: { model?: string; effort?: Bot['effort'] }): Promise<Bot>
  /** memoria.md of the bot ('' when empty). */
  botMemory(botId: string): Promise<string>
  /** Saves memoria.md (cut at BOT_LIMITS.memoryBytes). */
  saveBotMemory(botId: string, text: string): Promise<void>
  /** What the bot spent today, in 7 and in 30 days, from the cost book. */
  botSpend(botId: string): Promise<BotSpend>
  // Phase 2 (automations). Schedules are routines with who { kind: 'bot' }: use saveRoutine & co.
  listBotTriggers(): Promise<BotEventTrigger[]>
  /** Creates (no id) or replaces an event trigger; throws a message for the form. */
  saveBotTrigger(draft: BotTriggerDraft): Promise<BotEventTrigger>
  deleteBotTrigger(id: string): Promise<void>
  setBotTriggerEnabled(id: string, enabled: boolean): Promise<BotEventTrigger>
  /** Pauses or resumes every automation of the bot (its routines and its event triggers). */
  setBotAutomationsEnabled(botId: string, enabled: boolean): Promise<void>
  /** Reads a sentence ("toda sexta às 17h, resuma a semana") into a proposal; saves nothing. */
  draftAutomation(text: string, floor: string): Promise<AutomationDraft>
  // Phase 3 (channels). A channel's thread uses botThread, markBotRead and searchBots with the channel id.
  listChannels(): Promise<Channel[]>
  /** Creates (no id) or replaces a channel; throws a message for the form. */
  saveChannel(draft: ChannelDraft): Promise<Channel>
  deleteChannel(id: string): Promise<void>
  /** The player wrote in a channel: @mentions go to those bots, otherwise the router picks. */
  postToChannel(channelId: string, text: string, attachments?: AttachmentInput[]): Promise<void>
  /** "→ Bot · trocar": sends that message to another member instead. */
  rerouteChannelMessage(channelId: string, itemId: string, botId: string): Promise<void>
  // ---------- Sala de CRM (docs/prd/sala-de-crm.md), phase 1 ----------
  /** Everything in crm.json: customers, deals, pipelines, payments, recurrences, suggestions and the rules. */
  crmList(): Promise<CrmData>
  /** Creates (no id) or replaces a customer; throws a message for the form (phone of another customer, no name). */
  saveCustomer(draft: CustomerDraft): Promise<Customer>
  /** Removes the customer with its deals, payments, recurrences and notes. The screen confirms first. */
  deleteCustomer(id: string): Promise<void>
  /** Adds a note to the customer (by the player). */
  addCrmNote(customerId: string, text: string): Promise<Customer>
  /** Creates (no id) or replaces a deal; a stage change goes into its history. */
  saveDeal(draft: DealDraft): Promise<Deal>
  /** Moves the deal to a stage, before `beforeId` (or to the end of the column). */
  moveDeal(id: string, stageId: string, beforeId?: string): Promise<Deal>
  deleteDeal(id: string): Promise<void>
  /** Creates or replaces a pipeline (its stages); refuses one without a won and a lost stage, or that drops a stage in use. */
  savePipeline(pipeline: Pipeline): Promise<Pipeline>
  /** Creates (no id) or replaces a payment; the invoice number comes from the main process. */
  savePayment(draft: PaymentDraft): Promise<Payment>
  /** Marks the payment paid on that date ('AAAA-MM-DD'); its dunning stops. */
  markPaid(id: string, paidOn: string): Promise<Payment>
  deletePayment(id: string): Promise<void>
  /** Creates or replaces a recurrence, then makes the payments already due (leadDays before the date). */
  saveRecurrence(draft: RecurrenceDraft): Promise<Recurrence>
  deleteRecurrence(id: string): Promise<void>
  /** Customers, deals and payments matching the text (name, company, phone, tag, invoice); best first. */
  crmSearch(query: string): Promise<CrmHit[]>
  /** Asks where to save and writes a CSV of those ids (cells starting with = + - @ get a '). Null = cancelled. */
  exportCrmCsv(kind: CrmCsvKind, ids: string[]): Promise<string | null>
  /** Picks a customers CSV (native dialog) and reads it into rows with their conflicts. Null = cancelled. */
  pickCustomersCsv(): Promise<CustomerImportPreview | null>
  /** Imports the rows; a phone that already exists follows its choice (default skip). Offers arrive off. */
  importCustomersCsv(rows: { draft: CustomerDraft; onConflict?: ImportChoice }[]): Promise<CustomerImportResult>
  /** LGPD: asks where to save and writes everything about the customer as JSON. Null = cancelled. */
  exportCustomerData(id: string): Promise<string | null>
  /** Configurações → CRM: the rules in crm.json. Unknown keys are dropped; a bad value keeps the current one. */
  saveCrmSettings(patch: Partial<CrmSettings>): Promise<CrmSettings>
  // ---------- Sala de CRM, phase 2 (WhatsApp; docs/prd/sala-de-crm-plano.md, CR-08 a CR-14) ----------
  /** Configurações → CRM → WhatsApp: address, instance, whether a token is stored, and the link. Never the token. */
  crmWhatsapp(): Promise<CrmWhatsappInfo>
  /**
   * Saves address, instance and, when given, the instance token (sealed by the OS vault). Refuses
   * http:// off this machine and the server's global key, with what to do.
   */
  saveCrmWhatsapp(draft: CrmWhatsappDraft): Promise<CrmWhatsappInfo>
  /** "Conectar": the QR code to read on the phone, or the state when already connected. */
  connectCrmWhatsapp(): Promise<CrmQr>
  /** "Testar": a fixed message to the connected number itself, through the Outbox. Answers what happened, pt-BR. */
  testCrmWhatsapp(): Promise<string>
  /** "Desconectar": logs the number out of the instance; the token stays stored. */
  disconnectCrmWhatsapp(): Promise<void>
  /** "Servidor local": reads, or turns on and off, the Evolution's containers (and Colima). One action at a time. */
  crmServer(action: CrmServerAction): Promise<CrmServerStatus>
  /** The Conversas list: one row per customer with a conversation, newest first. */
  crmConversations(): Promise<ConversationSummary[]>
  /** A page of one conversation, newest last; `before` = the id to page back from. Opening marks it read. */
  crmConversation(customerId: string, before?: string): Promise<ConversationPage>
  /** The player writes and sends; the gate decides. The draft comes back with the decision (held, blocked, scheduled, sent). */
  crmSend(input: CrmSendInput): Promise<Draft>
  /** A draft card: Enviar, Enviar mesmo assim or Descartar; `text` = the player edited it first. */
  crmDraft(customerId: string, draftId: string, action: DraftAction, text?: string): Promise<Draft>
  /** "Passar para mim" (true) or "Devolver ao bot" (false). */
  crmHandOff(customerId: string, toPlayer: boolean): Promise<Customer>
  /** "Conferir no WhatsApp": asks the server whether the first phone has WhatsApp; sets phoneChecked. */
  crmCheckPhone(customerId: string): Promise<Customer>
  /** "Parar tudo" (true) cancels the queue and blocks every send until it is turned off (false). */
  crmStopAll(on: boolean): Promise<CrmSettings>
  // ---------- Computador do agente ----------
  /** What the agent did on its computer since `cursor` (everything without one). Asked every second while the screen is open. */
  computerFeed(agentId: string, cursor?: string): Promise<ComputerFeed>
  /** A picture of the feed (ComputerImage.key) as a data: URL; null when it is gone. */
  computerImage(agentId: string, key: string): Promise<string | null>
  /** A folder of the agent's project (its root when missing), folders first. */
  computerDir(agentId: string, path?: string): Promise<ComputerEntry[]>
  /** A file inside the agent's folder, or one its session used. */
  computerFile(agentId: string, path: string): Promise<ComputerFile>
  /** Files changed since the agent's branch began (or since the last commit), newest first. */
  computerChanges(agentId: string): Promise<ComputerEntry[]>
  /** Unified diff of one of them; '' when it did not change. */
  computerDiff(agentId: string, path: string): Promise<string>
  /** Pictures, videos and audio the agent made, read or named, newest first. */
  computerMedia(agentId: string): Promise<ComputerEntry[]>
  /** On the player's own computer: the file in its folder, or in Cursor/VS Code (false when neither is installed). */
  computerReveal(agentId: string, path: string, where: 'folder' | 'editor'): Promise<boolean>
  onEvent(cb: (e: OfficeEvent) => void): () => void
}

/** Modo mini, in the pet window's CSS pixels (y grows down). */
export interface PetGeometry {
  width: number
  height: number
  /** Where the feet of an agent on the ground are. */
  floor: number
  /** The macOS Dock at the bottom, a platform they jump onto; null without one. */
  dock: { left: number; right: number; top: number } | null
  /** False when the Dock's width is an estimate (no Accessibility access). */
  exact: boolean
}
