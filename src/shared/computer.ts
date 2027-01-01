import type { ComputerFileKind, ComputerItem, ComputerLink } from './types'

// The agent's computer (ui/computer): the pure parts, shared by the main process and the screen.

const IMAGE = /\.(png|jpe?g|webp|gif)$/i
const VIDEO = /\.(mp4|mov|m4v|webm)$/i
const AUDIO = /\.(mp3|wav|m4a)$/i
const MARKDOWN = /\.(md|mdx|markdown)$/i
/** Formats the page cannot show as text, known by name (the rest is checked by its bytes). */
const BINARY = /\.(pdf|zip|gz|tgz|dmg|exe|ico|icns|tiff?|heic|psd|woff2?|ttf|otf|sqlite|db|wasm|node|so|dylib|dll|bin|xlsx?|docx?|pptx?)$/i

/** What a file is by its name; the reader still checks the bytes of a 'text'. */
export function fileKind(path: string): ComputerFileKind {
  if (IMAGE.test(path)) return 'image'
  if (VIDEO.test(path)) return 'video'
  if (AUDIO.test(path)) return 'audio'
  if (MARKDOWN.test(path)) return 'markdown'
  if (BINARY.test(path)) return 'binary'
  return 'text'
}

/** Images, videos and audio: what the Imagens window shows. */
export const isMedia = (path: string): boolean => IMAGE.test(path) || VIDEO.test(path) || AUDIO.test(path)

/**
 * Files that usually hold keys and passwords. The screen covers them until you ask: it follows
 * the agent by itself, and someone may be looking at your monitor (a call, a recording).
 */
export function isSecretPath(path: string): boolean {
  const name = baseName(path).toLowerCase()
  if (/^\.env(\.|$)/.test(name)) return !/\.(example|sample|template|dist)$/.test(name)
  if (/\.(pem|key|p12|pfx|jks|keystore|ppk)$/.test(name)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) || name === '.npmrc' || name === '.netrc' || name === '.pgpass') return true
  if (/^(credentials|secrets?|service-?account)(\.[\w-]+)?$/.test(name)) return true
  return /[\\/]\.(ssh|aws|gnupg)[\\/]/.test(path)
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** `path` as seen from `root` ("src/app.ts"); null when it is outside. */
export function underRoot(root: string, path: string): string | null {
  const r = root.replace(/[\\/]+$/, '')
  if (path === r) return ''
  return path.startsWith(r + '/') || path.startsWith(r + '\\') ? path.slice(r.length + 1) : null
}

/** Web addresses in a text, in order, once each; sentence punctuation and closing marks stay out. */
export function linksIn(text: string, max = 40): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`\\|{}]+/gi)) {
    let url = m[0].replace(/[.,;:!?*_\]]+$/, '')
    // a closing parenthesis only belongs to the address when it was opened there
    while (url.endsWith(')') && url.split('(').length < url.split(')').length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '')
    if (!parseUrl(url)) continue
    out.add(url)
    if (out.size >= max) break
  }
  return [...out]
}

export function parseUrl(url: string): URL | null {
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname ? u : null
  } catch {
    return null
  }
}

/** "github.com" */
export const hostOf = (url: string): string => parseUrl(url)?.host.replace(/^www\./, '') ?? url

/** Paths of images, videos and audio named in a command or in its output (absolute or relative). */
export function mediaPathsIn(text: string, max = 40): string[] {
  const out = new Set<string>()
  // web addresses are not files; quoted paths go first, since only those may hold spaces
  let rest = text.replace(/https?:\/\/\S+/g, ' ')
  const take = (re: RegExp) => {
    rest = rest.replace(re, (all: string, path: string) => {
      if (!/[*?${}]/.test(path) && out.size < max) out.add(path)
      return ' '.repeat(Math.min(all.length, 1))
    })
  }
  take(/"([^"\n]{1,400}\.(?:png|jpe?g|webp|gif|mp4|mov|m4v|webm|mp3|wav|m4a))"/gi)
  take(/'([^'\n]{1,400}\.(?:png|jpe?g|webp|gif|mp4|mov|m4v|webm|mp3|wav|m4a))'/gi)
  take(/((?:\b[a-z]:(?=[\\/]))?[^\s"'`<>()[\],;:=|]{1,400}\.(?:png|jpe?g|webp|gif|mp4|mov|m4v|webm|mp3|wav|m4a))(?![\w.])/gi)
  return [...out]
}

export type ComputerApp = 'files' | 'editor' | 'terminal' | 'browser' | 'images'

/** The window where an item happens; null for what has no window (its messages). */
export function appOf(item: ComputerItem): ComputerApp | null {
  switch (item.kind) {
    case 'write':
      return isMedia(item.path) ? 'images' : 'editor'
    case 'read':
      return isMedia(item.path) || item.images?.length ? 'images' : 'editor'
    case 'command':
    case 'find':
      return 'terminal'
    case 'page':
    case 'search':
      return 'browser'
    case 'tool':
      return item.images?.length ? 'images' : 'terminal'
    default:
      return null
  }
}

export interface VisitedLink extends ComputerLink {
  /** Where it came from: a page it read, a search result, or an address it wrote or printed. */
  from: 'page' | 'search' | 'text'
  t: number
}

/** Every address of the session, newest first, once each (the strongest origin wins). */
export function linksOf(items: ComputerItem[]): VisitedLink[] {
  const rank = { page: 2, text: 1, search: 0 }
  const out = new Map<string, VisitedLink>()
  const add = (url: string, title: string, from: VisitedLink['from'], t: number) => {
    const old = out.get(url)
    if (old && rank[old.from] > rank[from]) {
      old.t = Math.max(old.t, t)
      return
    }
    out.set(url, { url, title: title || old?.title || '', from, t })
  }
  for (const it of items) {
    if (it.kind === 'page') add(it.url, '', 'page', it.t)
    else if (it.kind === 'search') for (const l of it.links) add(l.url, l.title, 'search', it.t)
    else if (it.kind === 'say' && !it.mine) for (const u of linksIn(it.text)) add(u, '', 'text', it.t)
    else if (it.kind === 'command' && isLocalServer(it.output)) for (const u of linksIn(it.output).filter(isLocalUrl)) add(u, '', 'text', it.t)
  }
  return [...out.values()].sort((a, b) => b.t - a.t)
}

/** http://localhost:5173 and friends: the site the agent has running. */
export function isLocalUrl(url: string): boolean {
  const host = parseUrl(url)?.hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]'
}

const isLocalServer = (text: string): boolean => /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(text)

/** Files the agent wrote or read this session, newest first, once each. */
export function touchedFiles(items: ComputerItem[]): { path: string; wrote: boolean; t: number }[] {
  const out = new Map<string, { path: string; wrote: boolean; t: number }>()
  for (const it of items) {
    if (it.kind !== 'write' && it.kind !== 'read') continue
    if (it.isError) continue
    const old = out.get(it.path)
    out.set(it.path, { path: it.path, wrote: it.kind === 'write' || !!old?.wrote, t: Math.max(it.t, old?.t ?? 0) })
  }
  return [...out.values()].sort((a, b) => b.t - a.t)
}

/** The block of settings on top of a note; as Markdown it would turn into one big heading. */
export const frontMatterAsCode = (text: string): string => text.replace(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/, '```yaml\n$1\n```\n')
