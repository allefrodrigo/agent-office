import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Account, AccountStatus, AgentSummary, PlanUsage, Settings } from '@shared/types'
import { ACCOUNT_COLORS, accountPool, MAIN_ACCOUNT, MAIN_NAME } from '@shared/accounts'
import { macLoginScript, winLoginScript } from './account-login'
import { findClaude } from './claude-path'
import { writeJsonAtomic } from './fs-safe'

/** A plan limit with no reset time (a bare 429): try that account again after this. */
const LIMIT_FALLBACK_MS = 5 * 60 * 1000

/**
 * Entries of ~/.claude that belong to one login and are never linked into another
 * account's folder: its credentials (Linux/Windows; macOS keeps them in the Keychain),
 * its global config, and the backups Claude Code restores that config from.
 */
const OWN = new Set(['.credentials.json', '.claude.json', '.claude.json.backup', 'backups', 'daemon', 'statsig', '.DS_Store'])
/** What the organization of a login sent it: another login has other rules. */
const FROM_ORG = /^(policy-limits|remote-settings)\.json/
/** Files worth a copy where Windows does not allow links to files (no developer mode). */
const COPIED = new Set(['settings.json', 'settings.local.json', 'CLAUDE.md', 'keybindings.json'])
/** In the account folder: hash of the original each copy was made from. */
const COPIES_FILE = '.agent-office-copies.json'

export function mainAccount(): Account {
  return { id: MAIN_ACCOUNT, name: MAIN_NAME, provider: 'claude', color: ACCOUNT_COLORS[0] }
}

/**
 * Environment for a Claude Code process on an account. Other accounts get
 * CLAUDE_CONFIG_DIR; the main one keeps the app's own login.
 */
export function accountEnv(account: Account | undefined): NodeJS.ProcessEnv {
  if (!account?.configDir) return { ...process.env }
  linkShared(account.configDir)
  return { ...process.env, CLAUDE_CONFIG_DIR: account.configDir }
}

/**
 * Links every shared entry of ~/.claude (settings, skills, agents, plugins, CLAUDE.md,
 * projects with sessions and memory…) into an account folder, so every login works
 * with the same setup and can resume the same sessions. Runs before each start, so
 * entries that show up in ~/.claude later get linked too. Entries Claude Code already
 * made inside the account folder are left alone.
 */
export function linkShared(dir: string): void {
  const home = join(homedir(), '.claude')
  mkdirSync(join(home, 'projects'), { recursive: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  dropOrgLinks(dir)
  if (process.platform === 'win32') refreshCopies(home, dir)
  for (const name of readdirSync(home)) {
    if (OWN.has(name) || name.endsWith('.lock')) continue
    const from = join(home, name)
    const link = join(dir, name)
    try {
      if (process.platform === 'win32') dropBroken(link)
      if (FROM_ORG.test(name) || present(link)) continue
      if (process.platform === 'win32') linkOnWindows(home, dir, name)
      else symlinkSync(from, link)
    } catch {
      // No rights, or gone meanwhile: that entry stays per account
    }
  }
}

/**
 * Versions up to 0.5.2-beta.2 linked the rules an organization sent to ~/.claude into every
 * account. Only the links go: the rules an account got for itself are files, and stay.
 */
export function dropOrgLinks(dir: string): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    try {
      if (FROM_ORG.test(name) && lstatSync(p).isSymbolicLink()) unlinkSync(p)
    } catch {
      // gone meanwhile
    }
  }
}

/** Removes a link that leads nowhere (only the link: a file or folder of the account stays). */
export function dropBroken(link: string): void {
  if (present(link) && lstatSync(link).isSymbolicLink() && !opens(link)) unlinkSync(link)
}

/**
 * Windows links a folder with a junction, which needs no rights. A junction to a file is made
 * without complaint and never opens (up to 0.5.2-beta.2 the files got one: dropBroken clears
 * them). A real link to a file needs developer mode; without it, the settings are copied and
 * refreshCopies keeps the copies up to date.
 */
export function linkOnWindows(home: string, dir: string, name: string, symlink: typeof symlinkSync = symlinkSync): void {
  const from = join(home, name)
  const link = join(dir, name)
  if (statSync(from).isDirectory()) return symlink(from, link, 'junction')
  try {
    symlink(from, link, 'file')
  } catch (err) {
    if (!COPIED.has(name)) throw err
    const hash = hashOf(from)
    copyFileSync(from, link)
    saveCopies(dir, { ...readCopies(dir), [name]: hash })
  }
}

/**
 * Copies again what changed in ~/.claude, before each start: a permission denied there must be
 * denied on every account. The original wins; what the account had changed goes to a .bak.
 */
export function refreshCopies(home: string, dir: string): void {
  const copies = readCopies(dir)
  let changed = false
  for (const [name, made] of Object.entries(copies)) {
    if (!COPIED.has(name)) continue
    const from = join(home, name)
    const copy = join(dir, name)
    try {
      const now = hashOf(from)
      if (now === made || lstatSync(copy).isSymbolicLink()) continue
      if (hashOf(copy) !== made) copyFileSync(copy, `${copy}.agent-office.bak`)
      copyFileSync(from, copy)
      copies[name] = now
      changed = true
    } catch {
      // One of the two is gone: the loop in linkShared makes the copy again
    }
  }
  if (changed) saveCopies(dir, copies)
}

const hashOf = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

function readCopies(dir: string): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, COPIES_FILE), 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function saveCopies(dir: string, copies: Record<string, string>): void {
  writeJsonAtomic(join(dir, COPIES_FILE), copies, { mode: 0o600 })
}

/** Claude accounts: which one each agent runs on, who hit a plan limit, who is logged in. */
export class Accounts extends EventEmitter {
  private status = new Map<string, AccountStatus>()
  /** Account id -> ms until which it is out (plan limit hit). */
  private limited = new Map<string, number>()

  constructor(
    private settings: () => Settings,
    private usage: () => PlanUsage[],
    /** Opens a file with the system's own program (shell.openPath): '' or what went wrong. */
    private open: (file: string) => Promise<string> = () => Promise.resolve('Não consegui abrir o terminal.'),
  ) {
    super()
  }

  list(): Account[] {
    return this.settings().accounts
  }

  get(id: string | undefined): Account | undefined {
    return this.list().find((a) => a.id === id)
  }

  name(id: string | undefined): string {
    return this.get(id)?.name ?? 'Conta removida'
  }

  /** Accounts an agent may run on: picked by hand, else its project floor's, else the default ones. */
  poolFor(agent: Pick<AgentSummary, 'cwd' | 'accounts'>): string[] {
    return accountPool(this.settings(), agent.cwd, agent.accounts)
  }

  /**
   * Account for an agent's next run. It stays on its current account while that one
   * has room (the prompt cache lives there), otherwise takes the least used one in the
   * 5-hour window. While the whole pool is out, the account the player borrowed for it
   * (from outside the pool) if that one has room. Else the first one: its error says when it renews.
   */
  pick(agent: Pick<AgentSummary, 'cwd' | 'accounts' | 'account'>, borrowed?: string): Account {
    const lent = borrowed && !this.out(borrowed) ? this.get(borrowed) : undefined
    return this.next(agent) ?? lent ?? this.get(this.poolFor(agent)[0]) ?? mainAccount()
  }

  /** An account of the agent's pool with room, other than `avoid`; undefined when none has. */
  next(agent: Pick<AgentSummary, 'cwd' | 'accounts' | 'account'>, avoid?: string): Account | undefined {
    const open = this.poolFor(agent).filter((id) => id !== avoid && !this.out(id))
    if (agent.account && open.includes(agent.account)) return this.get(agent.account)
    open.sort((a, b) => this.fiveHour(a) - this.fiveHour(b))
    return this.get(open[0])
  }

  /** The account hit a plan limit: agents skip it until `resetsAt` (ms). */
  limitHit(id: string, resetsAt?: number): void {
    this.limited.set(id, resetsAt && resetsAt > Date.now() ? resetsAt : Date.now() + LIMIT_FALLBACK_MS)
    this.emit('changed', this.statuses())
    this.emit('limit', id)
  }

  statuses(): AccountStatus[] {
    const now = Date.now()
    return this.list().map((a) => {
      const until = this.limited.get(a.id)
      return { ...(this.status.get(a.id) ?? { id: a.id, loggedIn: null }), limitedUntil: until && until > now ? until : undefined }
    })
  }

  /** Reads the login of every account with `claude auth status`. */
  async check(): Promise<AccountStatus[]> {
    const claude = findClaude()
    await Promise.all(
      this.list().map(async (a) => {
        this.status.set(a.id, claude ? await authStatus(claude, a) : { id: a.id, loggedIn: null, error: 'Claude Code não encontrado.' })
      }),
    )
    const out = this.statuses()
    this.emit('changed', out)
    return out
  }

  /** Some account is not known to be logged in: worth checking again when the user comes back. */
  unsure(): boolean {
    return this.list().some((a) => this.status.get(a.id)?.loggedIn !== true)
  }

  /** A new account with its own config folder, ~/.claude-<name>. Not saved: the caller adds it to Settings. */
  create(name: string): Account {
    const clean = name.trim().slice(0, 32) || 'Conta'
    const used = new Set(this.list().map((a) => a.configDir))
    const base = slug(clean)
    let dir = join(homedir(), `.claude-${base}`)
    for (let n = 2; used.has(dir); n++) dir = join(homedir(), `.claude-${base}-${n}`)
    linkShared(dir)
    return { id: randomUUID(), name: clean, provider: 'claude', configDir: dir, color: ACCOUNT_COLORS[this.list().length % ACCOUNT_COLORS.length] }
  }

  /** Opens a terminal running `claude auth login` on the account; the browser does the rest. */
  async login(id: string): Promise<{ ok: boolean; message?: string }> {
    const account = this.get(id)
    if (!account) return { ok: false, message: 'Conta não encontrada.' }
    const claude = findClaude()
    if (!claude) return { ok: false, message: 'Não encontrei o Claude Code neste computador.' }
    if (account.configDir) linkShared(account.configDir)
    const file = join(tmpdir(), `agent-office-login-${account.id.replace(/[^\w-]/g, '')}`)
    if (process.platform === 'darwin') {
      writeFileSync(`${file}.command`, macLoginScript(claude, account), { mode: 0o700 })
      return new Promise((resolve) => {
        execFile('open', ['-a', 'Terminal', `${file}.command`], (err) => resolve(err ? { ok: false, message: err.message } : { ok: true }))
      })
    }
    if (process.platform === 'win32') {
      try {
        writeFileSync(`${file}.cmd`, winLoginScript(claude, account))
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
      const problem = await this.open(`${file}.cmd`)
      return problem ? { ok: false, message: `Não consegui abrir o terminal: ${problem}` } : { ok: true }
    }
    return { ok: false, message: 'Copie o comando ao lado, rode no terminal e digite /login.' }
  }

  /** Out of plan, logged out or at 100% of a window: agents skip it. */
  out(id: string): boolean {
    const until = this.limited.get(id)
    if (until && until > Date.now()) return true
    if (this.status.get(id)?.loggedIn === false) return true
    const u = this.usage().find((x) => x.accountId === id)
    return !!u?.windows.some((w) => (w.key === 'five_hour' || w.key === 'seven_day') && w.percent >= 100 && (!w.resetsAt || w.resetsAt > Date.now()))
  }

  private fiveHour(id: string): number {
    return this.usage().find((x) => x.accountId === id)?.windows.find((w) => w.key === 'five_hour')?.percent ?? 0
  }
}

function authStatus(claude: string, account: Account): Promise<AccountStatus> {
  return new Promise((resolve) => {
    execFile(claude, ['auth', 'status', '--json'], { env: accountEnv(account), timeout: 15000 }, (err, stdout) => {
      // Logged out exits non-zero but still prints the JSON.
      try {
        const s = JSON.parse(String(stdout)) as { loggedIn?: boolean; email?: string; subscriptionType?: string }
        resolve({ id: account.id, loggedIn: s.loggedIn === true, email: s.email || undefined, plan: s.subscriptionType || undefined })
      } catch {
        resolve({ id: account.id, loggedIn: null, error: err?.message ?? 'Resposta inesperada do Claude Code.' })
      }
    })
  })
}

/** "Trabalho 2" -> "trabalho-2" */
function slug(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  return s || 'conta'
}

/** False for a link that leads nowhere. */
function opens(p: string): boolean {
  try {
    statSync(p)
    return true
  } catch {
    return false
  }
}

/** True for anything at the path, a broken link included. */
function present(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}
