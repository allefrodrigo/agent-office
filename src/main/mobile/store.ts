import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { MOBILE_LIMITS, type PushSub } from '@shared/mobile'
import { writeJsonAtomic } from '../fs-safe'
import { log, secret } from '../log'
import { pushSubSchema } from './push'

// userData/celular.json: "Ativar mobile" and the phones that may come in. Mode 0600, and out of
// the backups and the export (it is not in DATA_FILES). A phone's key never touches the disk:
// only its SHA-256 does, so a copy of this file opens nothing.

export const MOBILE_FILE = 'celular.json'

const DAY = 86_400_000
/** `seenAt` is for a list of days: writing every visit would be noise. */
const SEEN_EVERY = 10 * 60_000

const phoneSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().min(1).max(60).catch('Celular'),
  addedAt: z.number().catch(0),
  seenAt: z.number().catch(0),
  push: pushSubSchema.optional().catch(undefined),
})
export type PhoneRecord = z.infer<typeof phoneSchema>

const fileSchema = z.object({
  on: z.boolean().catch(false),
  /** The Tailscale address this app published: the only one it may turn off. */
  published: z.object({ port: z.number(), targets: z.array(z.string().max(100)).max(20) }).optional().catch(undefined),
  /** Signs the notifications, so only this office may send one to these phones. */
  vapid: z.object({ publicKey: z.string().max(200), privateKey: z.string().max(200) }).optional().catch(undefined),
  phones: z
    .array(z.unknown())
    .catch([])
    .transform((list) => list.flatMap((p) => (phoneSchema.safeParse(p).success ? [phoneSchema.parse(p)] : []))),
})
type MobileFile = z.infer<typeof fileSchema>

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')

export class MobileStore {
  private file: string
  private data: MobileFile

  constructor(
    dir: string,
    private now: () => number = Date.now,
  ) {
    this.file = join(dir, MOBILE_FILE)
    this.data = this.read()
  }

  private read(): MobileFile {
    if (existsSync(this.file)) {
      try {
        const r = fileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
        if (r.success) {
          secret(r.data.vapid?.privateKey)
          return r.data
        }
      } catch {
        // falls through to an empty file
      }
      log.warn('Celular: celular.json ilegível; os celulares precisam de um código novo')
    }
    return { on: false, phones: [] }
  }

  private write(): void {
    writeJsonAtomic(this.file, this.data, { mode: 0o600 })
    try {
      chmodSync(this.file, 0o600)
    } catch {
      // Windows: the mode is not enforced there
    }
  }

  get on(): boolean {
    return this.data.on
  }

  set on(on: boolean) {
    this.data.on = on
    this.write()
  }

  get published(): { port: number; targets: string[] } | undefined {
    return this.data.published
  }

  set published(p: { port: number; targets: string[] } | undefined) {
    this.data.published = p
    this.write()
  }

  /** The key pair that signs the notifications, made on the first use. */
  vapid(): { publicKey: string; privateKey: string } {
    if (this.data.vapid) return this.data.vapid
    const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url')
    this.data.vapid = { publicKey, privateKey: jwk.d! }
    secret(jwk.d!)
    this.write()
    return this.data.vapid
  }

  /** The phones that may still come in; the ones away for too long are forgotten on the way. */
  phones(): readonly PhoneRecord[] {
    const alive = this.data.phones.filter((p) => this.now() - Math.max(p.seenAt, p.addedAt) < MOBILE_LIMITS.idleDays * DAY)
    if (alive.length !== this.data.phones.length) {
      this.data.phones = alive
      this.write()
    }
    return alive
  }

  /** A new phone. Returns the key it keeps in its cookie: `<id>.<32 random bytes>`. */
  add(name: string): { id: string; key: string } {
    const id = randomBytes(8).toString('hex')
    const key = `${id}.${randomBytes(32).toString('base64url')}`
    const at = this.now()
    this.data.phones = [...this.phones(), { id, hash: hashOf(key), name: name.slice(0, 60) || 'Celular', addedAt: at, seenAt: at }]
    this.write()
    return { id, key }
  }

  /** The phone of a cookie, or undefined. */
  byKey(key: string | undefined): PhoneRecord | undefined {
    if (!key || key.length > 200) return undefined
    const phone = this.phones().find((p) => p.id === key.split('.')[0])
    return phone && timingSafeEqual(Buffer.from(hashOf(key), 'hex'), Buffer.from(phone.hash, 'hex')) ? phone : undefined
  }

  private patch(id: string, patch: Partial<PhoneRecord>): void {
    this.data.phones = this.data.phones.map((p) => (p.id === id ? { ...p, ...patch } : p))
    this.write()
  }

  seen(id: string): void {
    const p = this.data.phones.find((x) => x.id === id)
    if (p && this.now() - p.seenAt > SEEN_EVERY) this.patch(id, { seenAt: this.now() })
  }

  setPush(id: string, push: PushSub | undefined): void {
    this.patch(id, { push })
  }

  remove(id: string): void {
    this.data.phones = this.data.phones.filter((p) => p.id !== id)
    this.write()
  }
}
