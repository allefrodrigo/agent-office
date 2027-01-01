import { mkdtempSync } from 'node:fs'
import { request, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { WebSocket } from 'ws'
import { MobileServer, type ServerDeps } from '../../src/main/mobile/server'
import { MobileStore } from '../../src/main/mobile/store'
import { encode, frame, Joiner, pieces, unframe, type FromPhone, type ToPhone } from '../../src/shared/mobile'

// The phone's door with real HTTP and WebSocket on 127.0.0.1, under the name the phone would use.

export const ORIGIN = 'https://mac.rede.ts.net:47611'
export const CODE = 'ABCDEFGHJKLM'

export interface Answer {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
  text: string
}

export interface Ask {
  method?: string
  headers?: Record<string, string | undefined>
  body?: string | Buffer
}

export async function door(over: Partial<ServerDeps> = {}) {
  const store = new MobileStore(mkdtempSync(join(tmpdir(), 'celular-')), over.now)
  const calls: { method: string; args: unknown[] }[] = []
  const handlers: Record<string, (...a: never[]) => unknown> = {}
  const deps: ServerDeps = {
    store,
    files: async (path) => ({ '/mobile.html': { type: 'text/html', body: Buffer.from('<p>escritório</p>') }, '/assets/a.js': { type: 'text/javascript', body: Buffer.from('1'), forever: true }, '/mobile/icon-192.png': { type: 'image/png', body: Buffer.from('p') } })[path] ?? null,
    channels: {
      call: (method, args) => {
        calls.push({ method, args })
        return handlers[method]?.(...(args as never[]))
      },
      send: (method, args) => void calls.push({ method, args }),
    },
    floors: () => [],
    changed: vi.fn(),
    paired: vi.fn(),
    vapid: () => store.vapid(),
    ...over,
  }
  const server = new MobileServer(deps)
  const port = await server.start()
  server.setOrigin(ORIGIN)

  const http = (path: string, { method = 'GET', headers = {}, body }: Ask = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const all: Record<string, string | undefined> = { Host: new URL(ORIGIN).host, ...(method === 'POST' ? { Origin: ORIGIN } : {}), ...headers }
      const req = request({ host: '127.0.0.1', port, path, method, headers: Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined)) }, (res) => {
        const parts: Buffer[] = []
        res.on('data', (p: Buffer) => parts.push(p))
        res.on('end', () => {
          const whole = Buffer.concat(parts)
          resolve({ status: res.statusCode!, headers: res.headers, body: whole, text: whole.toString('utf8') })
        })
      })
      req.on('error', reject)
      req.end(body)
    })

  /** A phone that already came in: its Cookie header. */
  const known = (name = 'iPhone') => {
    const { id, key } = store.add(name)
    return { id, cookie: `__Host-agent-office=${key}` }
  }

  const socket = (headers: Record<string, string | undefined>, path = '/line') =>
    new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: Object.fromEntries(Object.entries({ Host: new URL(ORIGIN).host, Origin: ORIGIN, ...headers }).filter((e): e is [string, string] => e[1] !== undefined)),
    })

  /** One page of a phone, without the page: says hello and keeps what comes. It goes back to the last line of its tab. */
  const lines = new Map<string, string>()
  const page = async (cookie: string, tab = 'aba-0123456789abcdef', got = 0, seat = lines.get(cookie + tab) ?? '') => {
    const ws = socket({ Cookie: cookie })
    const parts = new Joiner()
    const read: { n: number; m: ToPhone }[] = []
    let code = 0
    ws.on('message', (d) => {
      const whole = parts.take(String(d))
      if (whole !== null) read.push(unframe<ToPhone>(whole))
    })
    ws.on('close', (c) => (code = c))
    ws.on('error', () => undefined)
    await new Promise((r, no) => (ws.once('open', r), ws.once('error', no)))
    let n = 0
    const p = {
      ws,
      read,
      get code() {
        return code
      },
      raw: (text: string) => ws.send(text),
      /** Outside the count. */
      now: (m: FromPhone) => ws.send(frame(0, encode(m))),
      say: (m: FromPhone, at = ++n) => pieces(frame(at, encode(m))).forEach((f) => ws.send(f)),
      count: (from: number) => (n = from),
      of: <T extends ToPhone['t']>(t: T) => read.map((r) => r.m).filter((m): m is Extract<ToPhone, { t: T }> => m.t === t),
      wait: <T extends ToPhone['t']>(t: T, times = 1) =>
        vi.waitFor(() => {
          const all = p.of(t)
          if (all.length < times) throw new Error(`esperava ${times} × ${t}`)
          return all[times - 1]
        }, 3_000),
      call: async (method: string, ...a: unknown[]) => {
        const id = ++ids
        p.say({ t: 'call', id, m: method, a })
        return vi.waitFor(() => {
          const r = read.map((x) => x.m).find((m) => (m.t === 'ok' || m.t === 'err') && m.id === id)
          if (!r) throw new Error(`sem resposta de ${method}`)
          return r as Extract<ToPhone, { t: 'ok' | 'err' }>
        }, 3_000)
      },
      gone: () => vi.waitFor(() => (code ? code : Promise.reject(new Error('ainda aberta'))), 3_000),
    }
    p.now({ t: 'hello', tab, seat, got })
    lines.set(cookie + tab, (await p.wait('ready')).seat)
    return p
  }
  let ids = 0

  return { server, store, deps, calls, handlers, http, known, socket, page, port }
}
export type Door = Awaited<ReturnType<typeof door>>
