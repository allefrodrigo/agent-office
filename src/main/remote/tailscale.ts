import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { TailnetDevice, TailscaleInfo } from '@shared/types'
import { log } from '../log'

/**
 * The Tailscale command line: is it on, which computers are there, who is calling, and the
 * published port. The app itself only listens on 127.0.0.1; `tailscale serve --tcp` is what
 * lets the tailnet reach it (ADR 0024). It turns off only the port it published, never
 * `serve reset`, which would take other programs' ports along.
 */

/** Where a paired office answers, on the tailnet. */
export const PEER_PORT = 47610

const TIMEOUT_MS = 10_000

export function cliCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'darwin') return ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
  if (platform === 'win32') return [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'].filter((d): d is string => !!d).map((d) => join(d, 'Tailscale', 'tailscale.exe'))
  return ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale']
}

export interface RunResult {
  code: number | null
  out: string
  err: string
}
export type Run = (args: string[]) => Promise<RunResult>

const node = z.object({
  HostName: z.string().catch(''),
  DNSName: z.string().catch(''),
  OS: z.string().catch(''),
  UserID: z.number().catch(0),
  Online: z.boolean().catch(false),
  Tags: z.array(z.string()).nullish(),
  TailscaleIPs: z.array(z.string()).nullish(),
})
const statusSchema = z.object({ BackendState: z.string().catch(''), Self: node.nullish(), Peer: z.record(z.string(), node).nullish() })
const serveSchema = z.object({ TCP: z.record(z.string(), z.object({ TCPForward: z.string().optional() })).nullish() })
const webSchema = z.object({
  TCP: z.record(z.string(), z.unknown()).nullish(),
  /** By "name:port". */
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })).nullish() })).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
})
/** Something else answers at the port: a folder, a text, plain TCP or more than one path. */
const OTHER = 'outro'
const whoisSchema = z.object({
  Node: z.object({ ComputedName: z.string().catch(''), Tags: z.array(z.string()).nullish() }),
  UserProfile: z.object({ ID: z.number() }),
})

export interface Who {
  /** The device's name on the tailnet. */
  name: string
  userId: number
  tagged: boolean
}

export class Tailscale {
  info: TailscaleInfo = { state: 'unknown' }
  private self: { userId: number; tagged: boolean } | null = null
  /** This computer's name on the tailnet, as browsers open it: mac.tail1234.ts.net. */
  host: string | null = null
  private bin: string | null = null

  constructor(
    private platform: NodeJS.Platform = process.platform,
    private runner?: Run,
    /** The same, waiting for the answer: only for the way out of the app. */
    private runnerSync?: (args: string[]) => string,
  ) {}

  private find(): string | null {
    if (this.bin && existsSync(this.bin)) return this.bin
    return (this.bin = cliCandidates(this.platform).find((p) => existsSync(p)) ?? null)
  }

  // The App Store app is the CLI too, when told so.
  private env = (): NodeJS.ProcessEnv => ({ ...process.env, TAILSCALE_BE_CLI: '1' })

  private run(args: string[]): Promise<RunResult> {
    if (this.runner) return this.runner(args)
    const bin = this.find()
    if (!bin) return Promise.resolve({ code: null, out: '', err: '' })
    return new Promise((resolve) => {
      const child = execFile(bin, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: this.env() }, (err, out, stderr) =>
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: String(out), err: String(stderr) }),
      )
      // `serve` may stop to ask; it gets no answer and gives up.
      child.stdin?.end()
    })
  }

  private async json<T>(schema: z.ZodType<T>, args: string[]): Promise<T | null> {
    const r = await this.run(args)
    try {
      const p = schema.safeParse(JSON.parse(r.out))
      return p.success ? p.data : null
    } catch {
      return null
    }
  }

  /** Reads the state again; returns the player's other computers. */
  async refresh(): Promise<TailnetDevice[]> {
    if (!this.runner && !this.find()) {
      this.self = null
      this.info = { state: 'missing' }
      return []
    }
    const s = await this.json(statusSchema, ['status', '--json'])
    const state: TailscaleInfo['state'] = !s ? 'stopped' : s.BackendState === 'Running' ? 'ready' : s.BackendState === 'NeedsLogin' || s.BackendState === 'NeedsMachineAuth' ? 'login' : 'stopped'
    this.info = state === 'ready' ? { ...this.info, state } : { state }
    this.self = s?.Self ? { userId: s.Self.UserID, tagged: !!s.Self.Tags?.length } : null
    this.host = s?.Self?.DNSName.replace(/\.$/, '').toLowerCase() || null
    if (state !== 'ready') return []
    return Object.values(s?.Peer ?? {})
      .filter((p) => p.UserID === this.self?.userId && !p.Tags?.length && /^(macos|windows|linux)$/i.test(p.OS) && p.TailscaleIPs?.length)
      .map((p) => ({ address: p.TailscaleIPs![0], name: p.DNSName.split('.')[0] || p.HostName, os: p.OS, online: p.Online }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  }

  /** The player's computer at this address is on and connected to the tailnet. */
  async awake(address: string): Promise<boolean> {
    return (await this.refresh()).some((d) => d.address === address && d.online)
  }

  async whois(ip: string): Promise<Who | null> {
    const w = await this.json(whoisSchema, ['whois', '--json', ip])
    return w ? { name: w.Node.ComputedName, userId: w.UserProfile.ID, tagged: !!w.Node.Tags?.length } : null
  }

  /** The caller belongs to the same person, on a device that is not a tagged server. Only ever a reason to refuse. undefined = Tailscale did not say. */
  async mine(ip: string): Promise<Who | null | undefined> {
    if (!this.self) await this.refresh()
    const who = await this.whois(ip)
    if (!who || !this.self) return undefined
    return !who.tagged && !this.self.tagged && who.userId === this.self.userId ? who : null
  }

  private async forward(port: number): Promise<string | null | undefined> {
    const s = await this.json(serveSchema, ['serve', 'status', '--json'])
    if (!s) return undefined
    const entry = s.TCP?.[String(port)]
    return entry ? (entry.TCPForward ?? '') : null
  }

  /**
   * Publishes 127.0.0.1:local on the tailnet. `ours` is where this app may have pointed it before: a
   * port that points anywhere else belongs to another program and is left alone. `about` runs
   * right before the change: whoever writes it down can undo it even if the app dies halfway.
   */
  async publish(port: number, local: number, ours: readonly string[] = [], about?: (target: string) => void): Promise<string | null> {
    const target = `127.0.0.1:${local}`
    const now = await this.forward(port)
    if (now === target) return this.fine(target)
    if (now === undefined) return this.failed('O Tailscale não respondeu. Confira se ele está aberto e conectado.')
    if (now !== null && !ours.includes(now)) return this.failed(`A porta ${port} do Tailscale já é usada por outro programa neste computador.`)
    about?.(target)
    const r = await this.run(['serve', '--bg', '--yes', `--tcp=${port}`, '--proxy-protocol=2', `tcp://${target}`])
    if (r.code === 0 && (await this.forward(port)) === target) return this.fine(target)
    const said = `${r.out}\n${r.err}`
    const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0]
    if (link) return this.failed('Sua rede do Tailscale ainda não libera o Serve. Abra a página, ative e tente de novo.', link)
    if (/proxy-protocol|flag provided but not defined/i.test(said)) return this.failed('Este Tailscale é antigo demais para o pareamento. Atualize o Tailscale.')
    if (/access denied|operator/i.test(said)) return this.failed('O Tailscale pediu permissão de administrador. No Linux, rode uma vez: sudo tailscale set --operator=$USER')
    log.warn(`Remoto: tailscale serve falhou (código ${r.code})`)
    return this.failed('O Tailscale não publicou a porta do escritório. Confira se ele está conectado e tente de novo.')
  }

  // ---------- HTTPS, for the player's phones (ADR 0027) ----------

  /** What the HTTPS port points at: null = nothing, undefined = Tailscale did not say. */
  private async web(port: number): Promise<{ target: string | null; open: boolean } | undefined> {
    const s = await this.json(webSchema, ['serve', 'status', '--json'])
    return s ? webOf(s, port) : undefined
  }

  /** `publish`, with HTTPS: Tailscale keeps the certificate and only the tailnet reaches it. */
  async publishWeb(port: number, local: number, ours: readonly string[] = [], about?: (target: string) => void): Promise<string | null> {
    const target = `http://127.0.0.1:${local}`
    const now = await this.web(port)
    if (!now) return this.failed('O Tailscale não respondeu. Confira se ele está aberto e conectado.')
    // WARNING: with Funnel on at this port, the whole internet would reach the office. Never publish there.
    if (now.open) return this.failed(`A porta ${port} está aberta para a internet (Tailscale Funnel). Desligue com: tailscale funnel --https=${port} off`)
    if (now.target === target) return this.fine(target)
    if (now.target !== null && !ours.includes(now.target)) return this.failed(`A porta ${port} do Tailscale já é usada por outro programa neste computador.`)
    about?.(target)
    const r = await this.run(['serve', '--bg', '--yes', `--https=${port}`, target])
    const after = await this.web(port)
    if (r.code === 0 && after?.target === target && !after.open) return this.fine(target)
    const said = `${r.out}\n${r.err}`
    const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0]
    if (link) return this.failed('Sua rede do Tailscale ainda não libera o HTTPS do Serve. Abra a página, ative e tente de novo.', link)
    if (/access denied|operator/i.test(said)) return this.failed('O Tailscale pediu permissão de administrador. No Linux, rode uma vez: sudo tailscale set --operator=$USER')
    log.warn(`Celular: tailscale serve falhou (código ${r.code})`)
    return this.failed('O Tailscale não publicou o endereço do celular. Confira se ele está conectado e tente de novo.')
  }

  /** As `unpublish`. */
  async unpublishWeb(port: number, ours: readonly string[]): Promise<boolean> {
    const now = await this.web(port)
    if (!now) return false
    if (now.target === null || !ours.includes(now.target)) return true
    return (await this.run(['serve', `--https=${port}`, 'off'])).code === 0
  }

  /** `unpublishWeb` on the way out of the app. */
  unpublishWebNow(port: number, ours: readonly string[]): boolean {
    try {
      const now = webOf(webSchema.parse(JSON.parse(this.runNow(['serve', 'status', '--json']))), port).target
      if (now !== null && ours.includes(now)) this.runNow(['serve', `--https=${port}`, 'off'])
      return true
    } catch {
      return false
    }
  }

  private fine(target: string): string {
    this.info = { state: 'ready' }
    return target
  }

  private failed(error: string, link?: string): null {
    this.info = { state: this.info.state, error, ...(link ? { link } : {}) }
    return null
  }

  /** True = the port is not ours any more. False = Tailscale did not say, or did not do it: keep the note and try again. */
  async unpublish(port: number, ours: readonly string[]): Promise<boolean> {
    const now = await this.forward(port)
    if (now === undefined) return false
    if (now === null || !ours.includes(now)) return true
    return (await this.run(['serve', `--tcp=${port}`, 'off'])).code === 0
  }

  private runNow(args: string[]): string {
    if (this.runnerSync) return this.runnerSync(args)
    const bin = this.runner ? null : this.find()
    if (!bin) throw new Error('no tailscale')
    return execFileSync(bin, args, { timeout: 2_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: this.env() })
  }

  /** `unpublish` on the way out of the app, when nothing can be waited for. */
  unpublishNow(port: number, ours: readonly string[]): boolean {
    try {
      const s = serveSchema.parse(JSON.parse(this.runNow(['serve', 'status', '--json'])))
      const now = s.TCP?.[String(port)]?.TCPForward
      if (now !== undefined && ours.includes(now)) this.runNow(['serve', `--tcp=${port}`, 'off'])
      return true
    } catch {
      // Tailscale is off: the port is not reachable either; the next start checks it.
      return false
    }
  }
}

function webOf(s: z.infer<typeof webSchema>, port: number): { target: string | null; open: boolean } {
  const at = (name: string) => name.endsWith(`:${port}`)
  const open = Object.entries(s.AllowFunnel ?? {}).some(([name, on]) => on && at(name))
  const sites = Object.entries(s.Web ?? {}).filter(([name]) => at(name))
  const paths = sites.flatMap(([, site]) => Object.entries(site.Handlers ?? {}))
  if (sites.length === 1 && paths.length === 1 && paths[0][0] === '/') return { target: paths[0][1].Proxy ?? OTHER, open }
  return { target: sites.length || s.TCP?.[String(port)] ? OTHER : null, open }
}
