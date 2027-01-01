import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { push, pushService, pushSubSchema, seal, vapidHeader } from '../src/main/mobile/push'
import { MOBILE_FILE, MobileStore } from '../src/main/mobile/store'
import { MOBILE_LIMITS } from '../src/shared/mobile'

const dir = () => mkdtempSync(join(tmpdir(), 'celular-'))
const DAY = 86_400_000

describe('MobileStore', () => {
  it('começa desligado e sem celulares', () => {
    const s = new MobileStore(dir())
    expect([s.on, s.phones(), s.published]).toEqual([false, [], undefined])
  })

  it('a chave do celular nunca chega ao disco, só a impressão dela', () => {
    const d = dir()
    const s = new MobileStore(d)
    const { id, key } = s.add('iPhone')
    const text = readFileSync(join(d, MOBILE_FILE), 'utf8')
    expect(text).toContain(id)
    expect(text).not.toContain(key.split('.')[1])
    if (process.platform !== 'win32') expect(statSync(join(d, MOBILE_FILE)).mode & 0o777).toBe(0o600)
    expect(new MobileStore(d).byKey(key)?.name).toBe('iPhone')
  })

  it('só a chave inteira abre', () => {
    const s = new MobileStore(dir())
    const a = s.add('A')
    const b = s.add('B')
    expect(s.byKey(a.key)?.id).toBe(a.id)
    for (const bad of [undefined, '', a.id, `${a.id}.`, `${a.key}x`, a.key.slice(0, -1), `${a.id}.${b.key.split('.')[1]}`, 'x'.repeat(500)]) expect(s.byKey(bad), String(bad)).toBeUndefined()
    s.remove(a.id)
    expect(s.byKey(a.key)).toBeUndefined()
    expect(s.byKey(b.key)?.id).toBe(b.id)
  })

  it('esquece quem não volta em 30 dias, e guarda quem volta', () => {
    const d = dir()
    let at = 1_000 * DAY
    const s = new MobileStore(d, () => at)
    const gone = s.add('some')
    const back = s.add('volta')
    at += (MOBILE_LIMITS.idleDays - 1) * DAY
    s.seen(back.id)
    at += 2 * DAY
    expect(s.phones().map((p) => p.name)).toEqual(['volta'])
    expect(s.byKey(gone.key)).toBeUndefined()
    expect(readFileSync(join(d, MOBILE_FILE), 'utf8')).not.toContain(gone.id)
  })

  it('arquivo estragado: começa vazio; registro estragado: só ele some', () => {
    const d = dir()
    writeFileSync(join(d, MOBILE_FILE), '{"on":tr')
    expect(new MobileStore(d).on).toBe(false)
    const ok = { id: 'a'.repeat(16), hash: 'b'.repeat(64), name: 'ok', addedAt: Date.now(), seenAt: Date.now() }
    writeFileSync(join(d, MOBILE_FILE), JSON.stringify({ on: true, phones: [{ id: '../x', hash: 'z' }, ok, { ...ok, id: 'c'.repeat(16), push: { endpoint: 'http://10.0.0.1/' } }] }))
    const s = new MobileStore(d)
    expect(s.on).toBe(true)
    expect(s.phones().map((p) => [p.id, p.push])).toEqual([['a'.repeat(16), undefined], ['c'.repeat(16), undefined]])
  })

  it('a assinatura dos avisos nasce uma vez', () => {
    const d = dir()
    const v = new MobileStore(d).vapid()
    expect(Buffer.from(v.publicKey, 'base64url')).toHaveLength(65)
    expect(new MobileStore(d).vapid()).toEqual(v)
  })
})

// RFC 8291, apêndice A: o exemplo oficial.
const RFC = {
  text: 'When I grow up, I want to be a watermelon',
  server: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  phone: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}
const sub = { endpoint: 'https://web.push.apple.com/abc', p256dh: RFC.p256dh, auth: RFC.auth }

describe('avisos no celular (Web Push)', () => {
  it('cifra como no exemplo da RFC 8291', () => {
    const pair = createECDH('prime256v1')
    pair.setPrivateKey(Buffer.from(RFC.server, 'base64url'))
    expect(seal(sub, RFC.text, Buffer.from(RFC.salt, 'base64url'), pair).toString('base64url')).toBe(RFC.body)
  })

  it('o celular abre, e cada aviso sai com chave e sal novos', () => {
    const open = (b: Buffer): string => {
      const me = createECDH('prime256v1')
      me.setPrivateKey(Buffer.from(RFC.phone, 'base64url'))
      const [salt, theirs, sealed] = [b.subarray(0, 16), b.subarray(21, 86), b.subarray(86)]
      const ikm = Buffer.from(hkdfSync('sha256', me.computeSecret(theirs), Buffer.from(RFC.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), me.getPublicKey(), theirs]), 32))
      const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
      const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
      const d = createDecipheriv('aes-128-gcm', key, nonce)
      d.setAuthTag(sealed.subarray(-16))
      return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]).subarray(0, -1).toString('utf8')
    }
    const [a, b] = [seal(sub, 'Ada terminou 🎉'), seal(sub, 'Ada terminou 🎉')]
    expect([open(a), open(b)]).toEqual(['Ada terminou 🎉', 'Ada terminou 🎉'])
    expect(a.equals(b)).toBe(false)
  })

  it('só os serviços dos navegadores recebem chamada deste computador', () => {
    for (const ok of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) expect(pushService(ok), ok).toBe(true)
    for (const bad of ['http://web.push.apple.com/x', 'https://push.apple.com.evil.com/x', 'https://evilpush.apple.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/', 'https://127.0.0.1/', 'https://localhost/', 'https://storage.googleapis.com/', 'file:///etc/passwd', '']) expect(pushService(bad), bad).toBe(false)
  })

  it('confere o tamanho das chaves do celular', () => {
    expect(pushSubSchema.safeParse(sub).success).toBe(true)
    expect(pushSubSchema.safeParse({ ...sub, p256dh: 'AAAA' }).success).toBe(false)
    expect(pushSubSchema.safeParse({ ...sub, auth: 'AAAA' }).success).toBe(false)
  })

  const v = new MobileStore(dir()).vapid()

  it('a assinatura confere com a chave pública e não diz quem é a pessoa', () => {
    const h = vapidHeader(sub.endpoint, v, 1_800_000_000_000)
    const [, head, claims, sig] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=/.exec(h)!
    const pub = Buffer.from(v.publicKey, 'base64url')
    const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } })
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true)
    const said = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { aud: string; exp: number; sub: string }
    expect(said).toMatchObject({ aud: 'https://web.push.apple.com', exp: 1_800_000_000 + 12 * 3600 })
    expect(said.sub).toMatch(/^https:/)
  })

  it('manda o texto cifrado e entende a resposta', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 }))
    const n = { title: 'Ada', body: 'Precisa da sua permissão', tag: 'a1' }
    expect(await push(sub, v, n, send)).toBe('ok')
    const [url, init] = send.mock.calls[0]
    expect(url).toBe(sub.endpoint)
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(Buffer.from(init!.body as Uint8Array).includes('permissão')).toBe(false)
    expect((init!.headers as Record<string, string>).Topic).toMatch(/^[\w-]{32}$/)
    for (const [status, r] of [[410, 'gone'], [404, 'gone'], [500, 'failed']] as const) expect(await push(sub, v, n, async () => new Response(null, { status }))).toBe(r)
    expect(await push(sub, v, n, () => Promise.reject(new Error('sem rede')))).toBe('failed')
  })

  it('um endereço de fora não gera chamada nenhuma', async () => {
    const send = vi.fn<typeof fetch>()
    expect(await push({ ...sub, endpoint: 'https://192.168.0.1/' }, v, { title: 'x', body: '', tag: '' }, send)).toBe('gone')
    expect(send).not.toHaveBeenCalled()
  })
})
