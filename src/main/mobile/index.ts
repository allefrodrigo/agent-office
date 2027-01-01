import { randomInt } from 'node:crypto'
import { CODE_ALPHABET, CODE_LENGTH } from '@shared/remote'
import type { MobileOffer, MobileState, OfficeEvent } from '@shared/types'
import { log } from '../log'
import type { Tailscale } from '../remote/tailscale'
import { push, type Notice } from './push'
import { MobileServer, type Channels, type PageFiles } from './server'
import type { MobileStore } from './store'

/**
 * Celular: "Ativar mobile" opens the door (server.ts) and publishes it on the player's tailnet.
 * Off, nothing runs: no port, no timer, no `tailscale` process.
 */

const REPUBLISH_MS = 60_000
const LOST_MS = 2_000

export interface MobileDeps {
  store: MobileStore
  tailscale: Tailscale
  /** The Tailscale HTTPS port. */
  port: number
  files: PageFiles
  channels: Channels
  floors(): { name: string; cwd: string }[]
  broadcast(e: OfficeEvent): void
  /** A phone just came in: the player at the computer should know. */
  paired?(name: string): void
  /** A page of a phone is gone for good. */
  left?(page: string): void
  /** Dev and tests: no Tailscale, the phone opens http://127.0.0.1:<port>. */
  direct?: { port: number }
  dev?: boolean
  send?: typeof fetch
}

export class MobileDesk {
  private server: MobileServer
  private url: string | undefined
  private starting = false
  private retry: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()
  private closed = false
  private announced = ''

  constructor(private d: MobileDeps) {
    this.server = new MobileServer({
      store: d.store,
      files: d.files,
      channels: d.channels,
      who: d.direct ? undefined : (ip) => d.tailscale.mine(ip),
      floors: d.floors,
      vapid: () => d.store.vapid(),
      changed: () => this.changed(),
      paired: d.paired,
      left: d.left,
      dev: d.dev,
    })
  }

  start(): void {
    if (this.d.store.on) void this.sync()
  }

  state(): MobileState {
    const { store, tailscale } = this.d
    const { state, error, link } = tailscale.info
    const why = !store.on || this.url || this.starting ? undefined : (error ?? (state === 'missing' ? 'Instale o Tailscale neste computador e no celular, com a mesma conta.' : 'O Tailscale está desligado neste computador. Conecte e tente de novo.'))
    return {
      on: store.on,
      starting: store.on && this.starting,
      ...(store.on && this.url ? { url: this.url } : {}),
      ...(why ? { error: why, ...(link ? { link } : {}) } : {}),
      phones: store.phones().map((p) => ({ id: p.id, name: p.name, addedAt: p.addedAt, seenAt: p.seenAt, online: this.server.online(p.id), push: !!p.push })),
    }
  }

  async enable(on: boolean): Promise<MobileState> {
    this.d.store.on = on
    log.info(on ? 'Celular: ligado' : 'Celular: desligado')
    await this.sync()
    return this.state()
  }

  /** One at a time: a click on and off cannot leave the address published. */
  private sync(): Promise<void> {
    this.starting = this.d.store.on && !this.url
    this.changed()
    this.queue = this.queue
      .then(() => this.settle())
      .catch((err: unknown) => log.error('Celular: falhou ao publicar:', err))
      .then(() => {
        this.starting = false
        this.changed()
      })
    return this.queue
  }

  private async settle(): Promise<void> {
    const { store, tailscale, direct, port } = this.d
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    if (this.closed) return
    if (!store.on) {
      this.url = undefined
      // Nobody comes in from here on. The port stays ours until Tailscale lets go of it: another
      // program listening there would get the phones, and their keys.
      this.server.shut()
      if (!direct && !(await tailscale.unpublishWeb(port))) return this.again()
      this.server.stop()
      return
    }
    const local = await this.server.start(direct?.port ?? 0)
    if (direct) {
      this.url = `http://127.0.0.1:${local}`
      return this.server.setOrigin(this.url)
    }
    await tailscale.refresh()
    if (this.closed) return
    const target = tailscale.info.state === 'ready' && tailscale.host ? await tailscale.publishWeb(port, local, () => this.lost()) : null
    if (this.closed) return
    this.url = target ? `https://${tailscale.host}:${port}` : undefined
    if (!target) return this.again()
    this.server.setOrigin(this.url!)
  }

  /** Tailscale closed, updated or changed accounts, and the address went with it. */
  private lost(): void {
    if (this.closed || !this.d.store.on) return
    log.warn('Celular: o endereço saiu do ar; publicando de novo')
    this.url = undefined
    this.starting = true
    this.changed()
    this.again(LOST_MS)
  }

  private again(ms = REPUBLISH_MS): void {
    if (this.closed) return
    if (this.retry) clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.sync(), ms)
    this.retry.unref?.()
  }

  /** The computer woke up, or the player asked to try again. */
  async wake(): Promise<void> {
    if (this.d.store.on) await this.sync()
  }

  offer(): MobileOffer {
    if (!this.url) throw new Error(this.state().error ?? 'O endereço do celular ainda não está pronto. Espere alguns segundos.')
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
    return { code, url: `${this.url}/#${code}`, expiresAt: this.server.offer(code) }
  }

  cancelOffer(): void {
    this.server.cancelOffer()
  }

  forget(id: string): void {
    this.d.store.remove(id)
    this.server.drop(id)
    this.changed()
  }

  onEvent(e: OfficeEvent): void {
    this.server.event(e)
  }

  /** Something happened and the player is not at the computer: the phones that asked for it get a notification. */
  notify(n: Notice): void {
    const { store } = this.d
    if (!store.on) return
    for (const p of store.phones()) {
      if (!p.push || this.server.watching(p.id)) continue
      void push(p.push, store.vapid(), n, this.d.send).then((r) => {
        if (r !== 'gone') return
        store.setPush(p.id, undefined)
        this.changed()
      })
    }
  }

  private changed(): void {
    if (this.closed) return
    const mobile = this.state()
    const key = JSON.stringify(mobile)
    if (key === this.announced) return
    this.announced = key
    this.d.broadcast({ type: 'mobile', mobile })
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    if (this.retry) clearTimeout(this.retry)
    this.server.shut()
    if (!this.d.direct) this.d.tailscale.unpublishWebNow(this.d.port)
    this.server.stop()
  }
}
