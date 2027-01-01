import type { OfficeAPI, OfficeEvent, OfficeState } from './types'

/**
 * Celular: the phone opens the same page as the window, and `window.office` there talks to this
 * computer over a WebSocket. Here is what both ends agree on: which functions a phone may call,
 * and how a value crosses the line.
 */

/** Where the office answers on the tailnet, over HTTPS. Another port in dev, so it never takes the installed app's place. */
export const MOBILE_PORT = 47611
export const MOBILE_DEV_PORT = 47612

export const MOBILE_LIMITS = {
  /** A QR code lives this long, for one phone. */
  offerMs: 5 * 60_000,
  /** Wrong codes before the one on the screen is burned. */
  tries: 5,
  phones: 10,
  /** A phone that does not come back for this long needs a new code. */
  idleDays: 30,
  /** One message from the phone: a voice take is 16 MB and a message's attachments 24 MB, in base64. */
  message: 48 * 1024 * 1024,
  /** A longer message crosses in pieces of this many characters. */
  piece: 32 * 1024,
  /** A file chosen on the phone (media for the studio, a CSV, an export). */
  upload: 512 * 1024 * 1024,
  /** Calls of one phone waiting for an answer. */
  calls: 64,
  /** Messages of one phone in 10 s. */
  rate: 600,
  /** What waits for a phone that is slow or away. Past this, or this long away, it starts over with the office of now. */
  waiting: { messages: 5_000, bytes: 32 * 1024 * 1024, ms: 10 * 60_000 },
  /** Pages of one phone (open or just dropped). */
  tabs: 6,
}

/**
 * What happens when the phone calls a function of the app:
 * - `yes`: runs on the computer, like a click there;
 * - `there`: runs, and what it opens shows on the computer's screen (the phone says so);
 * - `here`: the phone does it by itself, and the computer refuses it;
 * - `no`: only on the computer. Who may come in is decided where the computer is: a stolen
 *   phone must not let another one in, nor raise what a paired computer may do (ADR 0026).
 */
export type MobileRule = 'yes' | 'there' | 'here' | 'no'

/** Every function of the app, one by one: a new one does not compile until someone decides here. */
export const MOBILE_RULES: Record<Exclude<keyof OfficeAPI, 'onEvent'>, MobileRule> = {
  mobileState: 'yes',
  mobileEnable: 'no',
  mobileOffer: 'no',
  mobileCancelOffer: 'no',
  mobileForget: 'no',
  remoteState: 'yes',
  remoteDevices: 'no',
  remoteOffer: 'no',
  remoteCancelOffer: 'no',
  remoteAccept: 'no',
  remotePair: 'no',
  remoteUpdatePeer: 'no',
  remoteForget: 'yes',
  remotePause: 'no',
  remoteRename: 'yes',
  remoteRetry: 'yes',
  farCall: 'yes',
  farWatch: 'yes',
  // Two screens would pull the same figure to two places: on paired computers, the window's one walks.
  presence: 'here',
  getState: 'yes',
  getLog: 'yes',
  getSubagentLog: 'yes',
  hire: 'yes',
  summon: 'yes',
  setCaffeine: 'yes',
  quitApp: 'yes',
  quitNow: 'yes',
  cancelQuit: 'yes',
  listWorktrees: 'yes',
  removeWorktreeAt: 'yes',
  cleanWorktrees: 'yes',
  isGitRepo: 'yes',
  prepareFire: 'yes',
  resultDiff: 'yes',
  openResultInEditor: 'there',
  discardResult: 'yes',
  commitResult: 'yes',
  openResultPR: 'yes',
  send: 'yes',
  pathForFile: 'here',
  interrupt: 'yes',
  compact: 'yes',
  duplicateAgent: 'yes',
  agentHistory: 'yes',
  callBack: 'yes',
  editAgent: 'yes',
  clearContext: 'yes',
  refreshUsage: 'yes',
  checkAccounts: 'yes',
  addAccount: 'yes',
  removeAccount: 'yes',
  leadAccount: 'yes',
  restoreMainAccount: 'yes',
  loginAccount: 'there',
  setAccountPool: 'yes',
  fire: 'yes',
  closeTerminal: 'yes',
  listSessions: 'yes',
  recall: 'yes',
  openInTerminal: 'there',
  respond: 'yes',
  ackResult: 'yes',
  continueOn: 'yes',
  pickFolder: 'yes',
  installBridge: 'yes',
  uninstallBridge: 'yes',
  saveSettings: 'yes',
  meetingWhisperModels: 'yes',
  saveTemplate: 'yes',
  deleteTemplate: 'yes',
  createTicket: 'yes',
  updateTicket: 'yes',
  moveTicket: 'yes',
  commentTicket: 'yes',
  deleteTicket: 'yes',
  closeTickets: 'yes',
  listClosed: 'yes',
  reopenTicket: 'yes',
  assignTicket: 'yes',
  delegateTicket: 'yes',
  openExternal: 'here',
  revealPath: 'there',
  radioVideo: 'yes',
  listSquads: 'yes',
  runSquad: 'yes',
  getLedger: 'yes',
  getStats: 'yes',
  refreshStats: 'yes',
  saveMarkdown: 'yes',
  copyText: 'here',
  listBackups: 'yes',
  restoreBackup: 'yes',
  openBackupsFolder: 'there',
  exportData: 'yes',
  importData: 'yes',
  reportError: 'yes',
  openLogs: 'there',
  copyDiagnostics: 'yes',
  appInfo: 'yes',
  selfUpdate: 'yes',
  machineView: 'yes',
  sleepAgent: 'yes',
  quitOpenApp: 'yes',
  githubRepos: 'yes',
  githubView: 'yes',
  stopProcess: 'yes',
  processOutput: 'yes',
  toolsView: 'yes',
  toggleMcp: 'yes',
  reconnectMcp: 'yes',
  togglePlugin: 'yes',
  revealSkill: 'there',
  updateStatus: 'yes',
  checkForUpdates: 'yes',
  installUpdate: 'yes',
  listRoutines: 'yes',
  saveRoutine: 'yes',
  deleteRoutine: 'yes',
  setRoutineEnabled: 'yes',
  duplicateRoutine: 'yes',
  runRoutineNow: 'yes',
  listMacJobs: 'yes',
  runMacJobNow: 'yes',
  macJobLog: 'yes',
  openMacJobLog: 'there',
  creativeStatus: 'yes',
  // The sign-in comes back to an address of the computer itself: it is finished there.
  codexLogin: 'there',
  codexUsage: 'yes',
  elevenUseFile: 'yes',
  elevenStoreKey: 'yes',
  elevenForget: 'yes',
  elevenVoices: 'yes',
  codexCancelLogin: 'yes',
  codexLogout: 'yes',
  creativeFolder: 'yes',
  pickMedia: 'yes',
  runCreative: 'yes',
  cancelCreative: 'yes',
  listFlows: 'yes',
  loadFlowTab: 'yes',
  saveFlowTab: 'yes',
  createFlow: 'yes',
  renameFlow: 'yes',
  deleteFlow: 'yes',
  reorderFlows: 'yes',
  listLibrary: 'yes',
  readLibraryText: 'yes',
  loadBrand: 'yes',
  saveBrand: 'yes',
  listRefs: 'yes',
  captureAds: 'yes',
  cancelCapture: 'yes',
  addRefs: 'yes',
  setRefTags: 'yes',
  removeRef: 'yes',
  micAccess: 'here',
  devMeetingWav: 'here',
  transcribe: 'yes',
  meetings: 'yes',
  meeting: 'yes',
  meetingCreate: 'yes',
  meetingStart: 'yes',
  meetingAudio: 'yes',
  meetingPause: 'yes',
  meetingResume: 'yes',
  meetingStop: 'yes',
  meetingRecover: 'yes',
  meetingNotes: 'yes',
  meetingEnhance: 'yes',
  meetingBlocks: 'yes',
  meetingAsk: 'yes',
  meetingTicket: 'yes',
  meetingDelete: 'yes',
  meetingTemplates: 'yes',
  meetingSaveTemplate: 'yes',
  meetingDoctor: 'yes',
  meetingAgent: 'yes',
  // The modo mini is a strip on the computer's screen.
  petEnter: 'here',
  petLeave: 'here',
  petInteractive: 'here',
  petFocus: 'here',
  petGeometry: 'here',
  listBots: 'yes',
  saveBot: 'yes',
  deleteBot: 'yes',
  duplicateBot: 'yes',
  setBotFlags: 'yes',
  markBotRead: 'yes',
  botThread: 'yes',
  searchBots: 'yes',
  sendToBot: 'yes',
  runBotNow: 'yes',
  stopBot: 'yes',
  newBotConversation: 'yes',
  configureBot: 'yes',
  botMemory: 'yes',
  saveBotMemory: 'yes',
  botSpend: 'yes',
  listBotTriggers: 'yes',
  saveBotTrigger: 'yes',
  deleteBotTrigger: 'yes',
  setBotTriggerEnabled: 'yes',
  setBotAutomationsEnabled: 'yes',
  draftAutomation: 'yes',
  listChannels: 'yes',
  saveChannel: 'yes',
  deleteChannel: 'yes',
  postToChannel: 'yes',
  rerouteChannelMessage: 'yes',
  crmList: 'yes',
  saveCustomer: 'yes',
  deleteCustomer: 'yes',
  addCrmNote: 'yes',
  saveDeal: 'yes',
  moveDeal: 'yes',
  deleteDeal: 'yes',
  savePipeline: 'yes',
  savePayment: 'yes',
  markPaid: 'yes',
  deletePayment: 'yes',
  saveRecurrence: 'yes',
  deleteRecurrence: 'yes',
  crmSearch: 'yes',
  exportCrmCsv: 'yes',
  pickCustomersCsv: 'yes',
  importCustomersCsv: 'yes',
  exportCustomerData: 'yes',
  saveCrmSettings: 'yes',
  crmWhatsapp: 'yes',
  saveCrmWhatsapp: 'yes',
  connectCrmWhatsapp: 'yes',
  testCrmWhatsapp: 'yes',
  disconnectCrmWhatsapp: 'yes',
  crmServer: 'yes',
  crmConversations: 'yes',
  crmConversation: 'yes',
  crmSend: 'yes',
  crmDraft: 'yes',
  crmHandOff: 'yes',
  crmCheckPhone: 'yes',
  crmStopAll: 'yes',
  computerFeed: 'yes',
  computerImage: 'yes',
  computerDir: 'yes',
  computerFile: 'yes',
  computerChanges: 'yes',
  computerDiff: 'yes',
  computerMedia: 'yes',
  computerReveal: 'there',
}

export type MobileMethod = keyof typeof MOBILE_RULES

/** The rule of a name that came over the line; undefined = the app has no such function. */
export const mobileRule = (method: string): MobileRule | undefined => (Object.hasOwn(MOBILE_RULES, method) ? MOBILE_RULES[method as MobileMethod] : undefined)

/** Functions the page calls without waiting for an answer (ipcRenderer.send in the preload). */
export const MOBILE_ONE_WAY: ReadonlySet<string> = new Set<MobileMethod>(['farWatch', 'reportError'])

// ---------- what goes over the line ----------

/** A native window of the computer, drawn on the phone instead. */
export type MobileAsk =
  | { kind: 'box'; message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number; danger?: boolean; checkboxLabel?: string; checkboxChecked?: boolean }
  | { kind: 'folder'; title: string; at: FolderView }
  | { kind: 'files'; title: string; extensions: string[]; multi: boolean }
  | { kind: 'copy'; text: string }

/** One folder of the computer, for the phone to walk through. */
export interface FolderView {
  path: string
  /** Missing at the top. */
  parent?: string
  folders: { name: string; path: string }[]
  /** Shortcuts: the floors' folders and the home. */
  places?: { name: string; path: string }[]
}

/**
 * Both ways, a message is `<number> <JSON>`. The numbers go up by one and each side keeps what the
 * other has not confirmed (`got`), so after the signal drops the line goes on where it stopped: a
 * message to an agent is never lost nor sent twice. 0 = outside the count, never sent again.
 *
 * A long one crosses in pieces (`pieces`), and whoever receives a piece answers `got` at least once a
 * second: on a slow network a photo takes minutes, and both ends must know the line is alive.
 */
export type ToPhone =
  /** `back`: the line goes on. Otherwise this is a new one, and whatever the page waited for is gone. `seat`: which line it is. */
  | { t: 'ready'; back: boolean; seat: string; heard: number; phone: string; push: boolean; vapid: string }
  | { t: 'got'; n: number }
  | { t: 'ok'; id: number; v: unknown }
  | { t: 'err'; id: number; message: string }
  | { t: 'ev'; e: OfficeEvent }
  | { t: 'ask'; id: string; ask: MobileAsk }
  /** Somebody at the computer took that question: the phone closes it. */
  | { t: 'over'; id: string }
  | { t: 'folder'; id: string; at: FolderView; error?: string }
  /** A file the computer made for this phone: one download. */
  | { t: 'get'; token: string; name: string }

export type FromPhone =
  /**
   * `tab`: this page, by a name it made up. `seat`: the line it was on, '' = none yet. `got`: the last
   * message it read there; on any other line that number means nothing.
   */
  | { t: 'hello'; tab: string; seat: string; got: number }
  | { t: 'got'; n: number }
  /** Is the line alive? */
  | { t: 'hi' }
  | { t: 'call'; id: number; m: string; a: unknown[] }
  | { t: 'send'; m: string; a: unknown[] }
  | { t: 'answer'; id: string; v: unknown }
  /** Walking through the folders of an `ask`. */
  | { t: 'walk'; id: string; path: string }
  /** The page is on the phone's screen: no notification for what it shows. */
  | { t: 'seen'; on: boolean }
  | { t: 'push'; sub: PushSub | null }

export interface PushSub {
  endpoint: string
  p256dh: string
  auth: string
}

/** Close codes of the WebSocket. `crowded`: too many pages of one phone, and a newer one came. */
export const LINE = { forgotten: 4001, off: 4002, slow: 4003, rude: 4004, crowded: 4005 }

// ---------- values ----------

// Electron's IPC carries undefined, dates, maps and bytes; JSON does not. A value JSON would lose
// goes as an object with one key that starts with `$`, and an object of the app's own with such a
// key goes as a list of pairs.

const CHUNK = 0x8000

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(s)
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

function pack(v: unknown): unknown {
  if (v === undefined) return { $u: 1 }
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : { $n: String(v) }
  if (typeof v !== 'object') return null
  if (v instanceof Uint8Array) return { $b: toBase64(v) }
  if (v instanceof ArrayBuffer) return { $a: toBase64(new Uint8Array(v)) }
  if (ArrayBuffer.isView(v)) return { $b: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) }
  if (v instanceof Date) return { $d: v.getTime() }
  if (v instanceof Map) return { $m: [...v].map(([k, x]) => [pack(k), pack(x)]) }
  if (v instanceof Set) return { $s: [...v].map(pack) }
  if (Array.isArray(v)) return v.map(pack)
  const entries = Object.entries(v).filter(([, x]) => x !== undefined)
  if (entries.some(([k]) => k.startsWith('$'))) return { $o: entries.map(([k, x]) => [k, pack(x)]) }
  return Object.fromEntries(entries.map(([k, x]) => [k, pack(x)]))
}

function unpack(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(unpack)
  const keys = Object.keys(v)
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const x = (v as Record<string, unknown>)[keys[0]]
    if (keys[0] === '$u') return undefined
    if (keys[0] === '$n') return Number(x)
    if (keys[0] === '$d') return new Date(Number(x))
    if (keys[0] === '$b') return fromBase64(String(x))
    if (keys[0] === '$a') return fromBase64(String(x)).buffer
    if (Array.isArray(x)) {
      if (keys[0] === '$s') return new Set(x.map(unpack))
      const pairs = x.filter((p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2)
      if (keys[0] === '$m') return new Map(pairs.map(([k, y]) => [unpack(k), unpack(y)]))
      if (keys[0] === '$o') return Object.fromEntries(pairs.map(([k, y]) => [String(k), unpack(y)]))
    }
    throw new Error('valor desconhecido')
  }
  return Object.fromEntries(keys.map((k) => [k, unpack((v as Record<string, unknown>)[k])]))
}

export const encode = (m: ToPhone | FromPhone): string => JSON.stringify(pack(m))
export const frame = (n: number, text: string): string => `${n} ${text}`
/** Throws on anything that is not one of ours. */
export const unframe = <T extends ToPhone | FromPhone>(text: string): { n: number; m: T } => {
  const at = text.indexOf(' ')
  const n = Number(text.slice(0, at))
  const m = at > 0 && Number.isSafeInteger(n) && n >= 0 ? unpack(JSON.parse(text.slice(at + 1))) : null
  if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') throw new Error('mensagem desconhecida')
  return { n, m: m as T }
}

/** A frame as it crosses: whole, or `+piece` for each part and `=piece` for the last. */
export function pieces(f: string): string[] {
  const out: string[] = []
  let from = 0
  while (f.length - from > MOBILE_LIMITS.piece) {
    let to = from + MOBILE_LIMITS.piece
    // Half of an emoji does not survive UTF-8.
    const last = f.charCodeAt(to - 1)
    if (last >= 0xd800 && last <= 0xdbff) to--
    out.push(`+${f.slice(from, to)}`)
    from = to
  }
  return from ? [...out, `=${f.slice(from)}`] : [f]
}

/** Puts the pieces of one WebSocket together again. */
export class Joiner {
  private parts: string[] = []
  private size = 0

  /** The whole frame; null = more to come. Throws when it grows past what a message may have. */
  take(text: string): string | null {
    if (text[0] !== '+' && text[0] !== '=') return text
    this.size += text.length - 1
    if (this.size > MOBILE_LIMITS.message) throw new Error('mensagem grande demais')
    this.parts.push(text.slice(1))
    if (text[0] === '+') return null
    const whole = this.parts.join('')
    this.parts = []
    this.size = 0
    return whole
  }
}

/** The messages of one side: numbered, and kept until the other side says it read them. */
export class Outbox {
  private n = 0
  private kept: { n: number; text: string }[] = []
  bytes = 0

  get size(): number {
    return this.kept.length
  }

  /** The frame to send. */
  add(text: string): string {
    this.kept.push({ n: ++this.n, text })
    this.bytes += text.length
    return frame(this.n, text)
  }

  /** The other side read up to `n`. */
  read(n: number): void {
    let cut = 0
    while (cut < this.kept.length && this.kept[cut].n <= n) this.bytes -= this.kept[cut++].text.length
    if (cut) this.kept.splice(0, cut)
  }

  /** What to send again after the line came back. */
  again(): string[] {
    return this.kept.map((k) => frame(k.n, k.text))
  }
}

// ---------- catching up ----------

/**
 * The phone slept past what the computer keeps for it: the events that take what it shows to the
 * office of now. The page follows them like any others, so what is open and typed stays.
 */
export function catchUp(old: OfficeState, now: OfficeState): OfficeEvent[] {
  const out: OfficeEvent[] = []
  const gone = <T extends { id: string }>(a: readonly T[], b: readonly T[]) => {
    const has = new Set(b.map((x) => x.id))
    return a.filter((x) => !has.has(x.id))
  }
  const fresh = <T extends { id: string }>(a: readonly T[], b: readonly T[]) => {
    const was = new Map(a.map((x) => [x.id, JSON.stringify(x)]))
    return b.filter((x) => was.get(x.id) !== JSON.stringify(x))
  }
  out.push({ type: 'settings', settings: now.settings }, { type: 'squads', squads: now.squads })
  for (const p of gone(old.permissions, now.permissions)) out.push({ type: 'permission:resolved', requestId: p.id, agentId: p.agentId })
  for (const r of gone(old.results, now.results)) out.push({ type: 'result:acked', resultId: r.id, agentId: r.agentId })
  for (const a of fresh(old.agents, now.agents)) out.push({ type: 'agent:upsert', agent: a })
  for (const a of gone(old.agents, now.agents)) out.push({ type: 'agent:removed', agentId: a.id })
  for (const p of fresh(old.permissions, now.permissions)) out.push({ type: 'permission:new', request: p })
  for (const r of fresh(old.results, now.results)) out.push({ type: 'result:new', result: r })
  for (const t of fresh(old.tickets, now.tickets)) out.push({ type: 'ticket:upsert', ticket: t })
  for (const t of gone(old.tickets, now.tickets)) out.push({ type: 'ticket:removed', ticketId: t.id })
  for (const id of Object.keys(old.offices)) if (!now.offices[id]) out.push({ type: 'remote:office', peerId: id, patch: null })
  out.push(
    { type: 'bridge:status', status: now.bridge },
    { type: 'usage', usage: now.usage },
    { type: 'accounts', accounts: now.accounts },
    { type: 'ledger:today', today: now.ledgerToday },
    { type: 'power', onBattery: now.onBattery },
    { type: 'backstage', processes: now.backstage },
    { type: 'routines', routines: now.routines },
    { type: 'macJobs', jobs: now.macJobs },
    { type: 'caffeine', awake: now.caffeineAwake },
    { type: 'remote', remote: now.remote },
    { type: 'mobile', mobile: now.mobile },
  )
  if (now.system) out.push({ type: 'system', system: now.system })
  return out
}
