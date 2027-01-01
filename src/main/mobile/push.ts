import { createCipheriv, createECDH, createHash, createPrivateKey, hkdfSync, randomBytes, sign, type ECDH } from 'node:crypto'
import { z } from 'zod'
import type { PushSub } from '@shared/mobile'
import { log } from '../log'

/**
 * Notifications on the phone with the page closed (Web Push). The text goes encrypted from here to
 * the phone (RFC 8291): Apple, Google or Mozilla only carry it. The VAPID signature (RFC 8292)
 * proves the message is from this office.
 */

/**
 * WARNING: the address to call comes from the phone. Only the browsers' own push services are
 * accepted, so nobody makes this computer call an address of their choice (SSRF).
 */
const SERVICES = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/]

export function pushService(endpoint: string): boolean {
  try {
    const u = new URL(endpoint)
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && SERVICES.some((s) => s.test(u.hostname))
  } catch {
    return false
  }
}

const bytes = (n: number) => (s: string) => Buffer.from(s, 'base64url').length === n
export const pushSubSchema = z.object({
  endpoint: z.string().max(2_000).refine(pushService),
  /** The phone's public key: an uncompressed P-256 point. */
  p256dh: z.string().max(200).refine(bytes(65)),
  auth: z.string().max(100).refine(bytes(16)),
})

export interface Vapid {
  publicKey: string
  privateKey: string
}

export interface Notice {
  title: string
  body: string
  /** The same tag replaces the notification before it. */
  tag: string
  /** What the click opens. */
  agentId?: string
  itemId?: string
  threadId?: string
}

function newPair(): ECDH {
  const pair = createECDH('prime256v1')
  pair.generateKeys()
  return pair
}

/** One aes128gcm record (RFC 8188) only the phone opens. `salt` and `pair` are new each time; only the test fixes them. */
export function seal(sub: PushSub, text: string, salt = randomBytes(16), pair = newPair()): Buffer {
  const ours = pair.getPublicKey()
  const theirs = Buffer.from(sub.p256dh, 'base64url')
  const shared = pair.computeSecret(theirs)
  const ikm = Buffer.from(hkdfSync('sha256', shared, Buffer.from(sub.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32))
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  // 2 = last record
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const head = Buffer.alloc(21)
  salt.copy(head, 0)
  head.writeUInt32BE(4_096, 16)
  head[20] = ours.length
  return Buffer.concat([head, ours, body])
}

/** `Authorization` of the push request: who sends, good for 12 hours. */
export function vapidHeader(endpoint: string, v: Vapid, now = Date.now()): string {
  const pub = Buffer.from(v.publicKey, 'base64url')
  const key = createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', d: v.privateKey, x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
  })
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  // The contact is the project's page, never the player's e-mail.
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://github.com/allefrodrigo/agent-office' }
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`
  const sig = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  return `vapid t=${unsigned}.${sig}, k=${v.publicKey}`
}

/** 'gone' = the phone turned the notifications off: forget the address. */
export async function push(sub: PushSub, v: Vapid, n: Notice, send: typeof fetch = fetch): Promise<'ok' | 'gone' | 'failed'> {
  if (!pushService(sub.endpoint)) return 'gone'
  const text = JSON.stringify({ ...n, title: n.title.slice(0, 120), body: n.body.slice(0, 300) })
  try {
    const r = await send(sub.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: vapidHeader(sub.endpoint, v),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        // After an hour off, what waited is in the office to see.
        TTL: '3600',
        Urgency: 'high',
        Topic: createHash('sha256').update(n.tag).digest('base64url').slice(0, 32),
      },
      body: new Uint8Array(seal(sub, text)),
    })
    if (r.status === 404 || r.status === 410) return 'gone'
    if (r.ok) return 'ok'
    log.warn(`Celular: o serviço de avisos respondeu ${r.status}`)
  } catch (err) {
    log.warn('Celular: o aviso não saiu:', err instanceof Error ? err.message : String(err))
  }
  return 'failed'
}
