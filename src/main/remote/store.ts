import { safeStorage } from 'electron'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import { REMOTE_LIMITS } from '@shared/remote'
import type { RemoteLevel } from '@shared/types'
import type { Sealer } from '../crm/vault'
import { writeJsonAtomic } from '../fs-safe'
import { log, secret } from '../log'
import { nameSchema } from './schema'
import { peerIdOf, rawPublic, type Identity } from './wire'

// userData/remoto.json: this computer's key (sealed by the system vault) and the paired
// computers. Mode 0600, and out of the backups and the export (it is not in DATA_FILES):
// a restored copy on another machine would be two computers with one identity.

export const REMOTE_FILE = 'remoto.json'

export const NO_VAULT =
  'Este computador não oferece um cofre para guardar a chave do pareamento (no Linux, instale e destrave o gnome-keyring ou o KWallet). Sem cofre, não dá para parear.'

const peerSchema = z.object({
  /** Ed25519 public key, 32 bytes in base64: who it is, whatever name or address it uses. */
  key: z.string().refine((s) => Buffer.from(s, 'base64').length === 32),
  name: nameSchema,
  platform: z.string().max(16).catch(''),
  /** Tailscale IP. */
  address: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65_535),
  pairedAt: z.number().catch(0),
  level: z.enum(['off', 'view', 'talk', 'command']).catch('off') satisfies z.ZodType<RemoteLevel>,
  floors: z.array(z.string().max(REMOTE_LIMITS.id)).max(200).catch([]),
  watch: z.boolean().catch(false),
})
export type PeerRecord = z.infer<typeof peerSchema>

const fileSchema = z.object({
  name: nameSchema.optional().catch(undefined),
  paused: z.boolean().catch(false),
  publicKey: z.string().max(64).optional().catch(undefined),
  sealed: z
    .string()
    .max(4_096)
    .regex(/^[A-Za-z0-9+/]+=*$/)
    .optional()
    .catch(undefined),
  /** The Tailscale port this app published: the only one it may turn off. More than one target = a change that was not confirmed. */
  published: z.object({ port: z.number(), targets: z.array(z.string().max(100)).max(20) }).optional().catch(undefined),
  peers: z
    .array(z.unknown())
    .catch([])
    .transform((list) => list.flatMap((p) => (peerSchema.safeParse(p).success ? [peerSchema.parse(p)] : []))),
})
type RemoteFile = z.infer<typeof fileSchema>

export class RemoteStore {
  private file: string
  private data: RemoteFile
  private identity: Identity | null = null

  constructor(
    dir: string,
    private sealer: Sealer | undefined = safeStorage,
    private platform: NodeJS.Platform = process.platform,
  ) {
    this.file = join(dir, REMOTE_FILE)
    this.data = this.read()
  }

  /** The system vault works here (a Linux without keyring does not count: its "encryption" is a fixed key). */
  vault(): boolean {
    try {
      if (!this.sealer?.isEncryptionAvailable()) return false
      return !(this.platform === 'linux' && this.sealer.getSelectedStorageBackend?.() === 'basic_text')
    } catch {
      return false
    }
  }

  private read(): RemoteFile {
    if (existsSync(this.file)) {
      try {
        const r = fileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
        if (r.success) return r.data
      } catch {
        // falls through to an empty file
      }
      log.warn('Remoto: remoto.json ilegível; os pareamentos precisam ser refeitos')
    }
    return { paused: false, peers: [] }
  }

  private write(): void {
    writeJsonAtomic(this.file, this.data, { mode: 0o600 })
    try {
      chmodSync(this.file, 0o600)
    } catch {
      // Windows: the mode is not enforced there
    }
  }

  /**
   * This computer's key, made on the first use. Throws NO_VAULT without a vault. A key the
   * vault no longer opens (another user, a reset keychain) is replaced, and the old pairings
   * go with it: the others would refuse the new key anyway.
   */
  me(): Identity {
    if (this.identity) return this.identity
    if (!this.vault()) throw new Error(NO_VAULT)
    if (this.data.sealed && this.data.publicKey) {
      try {
        const der = this.sealer!.decryptString(Buffer.from(this.data.sealed, 'base64'))
        secret(der)
        const privateKey = createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' })
        return (this.identity = { privateKey, publicKey: this.data.publicKey })
      } catch {
        log.warn('Remoto: o cofre do sistema não abriu a chave deste computador; os pareamentos precisam ser refeitos')
        this.data.peers = []
      }
    }
    const pair = generateKeyPairSync('ed25519')
    const der = (pair.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64')
    secret(der)
    const publicKey = rawPublic(pair.publicKey).toString('base64')
    this.data = { ...this.data, publicKey, sealed: this.sealer!.encryptString(der).toString('base64') }
    this.write()
    return (this.identity = { privateKey: pair.privateKey, publicKey })
  }

  get name(): string {
    const host = hostname().replace(/\.(local|lan|home)$/i, '')
    // macOS turns "MacBook de Ana" into MacBook-de-Ana
    return this.data.name ?? nameSchema.catch('Computador').parse(this.platform === 'darwin' ? host.replace(/-/g, ' ') : host)
  }

  set name(name: string) {
    this.data.name = name
    this.write()
  }

  get paused(): boolean {
    return this.data.paused
  }

  set paused(on: boolean) {
    this.data.paused = on
    this.write()
  }

  get published(): { port: number; targets: string[] } | undefined {
    return this.data.published
  }

  set published(p: { port: number; targets: string[] } | undefined) {
    this.data.published = p
    this.write()
  }

  peers(): (PeerRecord & { id: string })[] {
    return this.data.peers.map((p) => ({ ...p, id: peerIdOf(p.key) }))
  }

  peer(id: string): (PeerRecord & { id: string }) | undefined {
    return this.peers().find((p) => p.id === id)
  }

  /** A new pairing, or the same computer paired again. */
  add(p: PeerRecord): string {
    const id = peerIdOf(p.key)
    this.data.peers = [...this.data.peers.filter((x) => peerIdOf(x.key) !== id), p]
    this.write()
    return id
  }

  update(id: string, patch: Partial<Omit<PeerRecord, 'key'>>): void {
    this.data.peers = this.data.peers.map((p) => (peerIdOf(p.key) === id ? { ...p, ...patch } : p))
    this.write()
  }

  remove(id: string): void {
    this.data.peers = this.data.peers.filter((p) => peerIdOf(p.key) !== id)
    this.write()
  }

  /** Every floor id this office has now, so a removed one does not linger in the grants. */
  floorsOf(ids: readonly string[], projects: { id: string }[]): string[] {
    const known = new Set([GROUND_FLOOR_ID, ...projects.map((p) => p.id)])
    return [...new Set(ids)].filter((f) => known.has(f))
  }
}
