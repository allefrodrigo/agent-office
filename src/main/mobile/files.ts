import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import type { PageFiles } from './server'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
}
const TEXT = /^(text\/|application\/json|image\/svg)/
const brotli = promisify(brotliCompress)

/** The built page (out/renderer). Each file is read and squeezed once: the phone may be on a mobile network. */
export function builtFiles(dir: string): PageFiles {
  const cache = new Map<string, ReturnType<PageFiles>>()
  return (path) => {
    let name: string
    try {
      name = normalize(decodeURIComponent(path)).replace(/^[\\/]+/, '')
    } catch {
      return Promise.resolve(null)
    }
    const type = TYPES[extname(name).toLowerCase()]
    if (!type || name.includes('\0') || name.startsWith('..') || !join(dir, name).startsWith(dir + sep)) return Promise.resolve(null)
    let file = cache.get(name)
    if (!file) {
      file = readFile(join(dir, name)).then(
        async (raw) => {
          // Vite puts the content's hash in the name of everything in assets/.
          const forever = /^assets[\\/]/.test(name)
          if (!TEXT.test(type) || raw.length < 1_024) return { type, body: raw, forever }
          const body = await brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
          return { type, body, encoding: 'br', forever }
        },
        () => (cache.delete(name), null),
      )
      cache.set(name, file)
    }
    return file
  }
}

/** `npm run dev`: the page comes from the dev server, always fresh. */
export function devFiles(base: string): PageFiles {
  return async (path, query = '') => {
    // Vite tells `?import` and `?url` apart from the file itself.
    const url = new URL(path + query, base)
    if (url.origin !== new URL(base).origin) return null
    const r = await fetch(url, { headers: { Accept: '*/*' }, signal: AbortSignal.timeout(20_000) }).catch(() => null)
    if (!r?.ok) return null
    return { type: r.headers.get('content-type') ?? 'application/octet-stream', body: Buffer.from(await r.arrayBuffer()) }
  }
}
