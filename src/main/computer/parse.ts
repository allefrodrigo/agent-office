import { isAbsolute, resolve } from 'node:path'
import { describeTool } from '@shared/describe'
import { parseUrl } from '@shared/computer'
import type { ComputerHunk, ComputerImage, ComputerItem, ComputerLink } from '@shared/types'

/**
 * Turns the lines of a session transcript (~/.claude/projects/<project>/<session>.jsonl) into what
 * the agent's computer shows. A tool call makes an item; its result completes it. The format is
 * Claude Code's own and may change: a line that does not fit is skipped, never an error.
 */

/** Text kept per item: the start and the end of a long output, never megabytes. */
const HEAD_CHARS = 12_000
const TAIL_CHARS = 28_000
const HUNK_LINES = 400
/** Items kept; older ones leave. */
export const MAX_ITEMS = 600

/** Where a picture's bytes are in the transcript: the line, and the block inside it. */
export interface ImageAt {
  offset: number
  length: number
  block: number
  inner: number | null
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The start and the end of a long text; `cut` when the middle left. */
export function clipOutput(text: string): { text: string; cut: boolean } {
  if (text.length <= HEAD_CHARS + TAIL_CHARS) return { text, cut: false }
  return { text: `${text.slice(0, HEAD_CHARS)}\n\n… ${(text.length - HEAD_CHARS - TAIL_CHARS).toLocaleString('pt-BR')} caracteres ocultos …\n\n${text.slice(-TAIL_CHARS)}`, cut: true }
}

/** Terminal colors and cursor moves are not text here. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\r(?=\n)/g
const plain = (text: string): string => text.replace(ANSI, '')

/** Runs of changed lines of a structuredPatch, each with its line in the new file. */
export function hunksOf(patch: unknown): ComputerHunk[] {
  const out: ComputerHunk[] = []
  for (const p of arr(patch)) {
    let line = typeof p.newStart === 'number' ? p.newStart : 0
    let run: ComputerHunk | null = null
    for (const raw of Array.isArray(p.lines) ? p.lines : []) {
      const l = str(raw)
      if (l.startsWith('+') || l.startsWith('-')) {
        if (!run) out.push((run = { line, removed: [], added: [] }))
        const side = l[0] === '+' ? run.added : run.removed
        if (side.length < HUNK_LINES) side.push(l.slice(1))
        if (l[0] === '+') line++
      } else if (!l.startsWith('\\')) {
        run = null
        line++
      }
    }
  }
  return out
}

/** The hunks an edit asked for, before (or without) the CLI's own patch: no line numbers. */
function askedHunks(input: Obj): ComputerHunk[] {
  const edits = Array.isArray(input.edits) ? arr(input.edits) : [input]
  return edits
    .filter((e) => typeof e.new_string === 'string' || typeof e.old_string === 'string')
    .map((e) => ({ line: 0, removed: str(e.old_string).split('\n').slice(0, HUNK_LINES), added: str(e.new_string).split('\n').slice(0, HUNK_LINES) }))
}

export class TranscriptParser {
  /** By id, oldest first. */
  readonly items = new Map<string, ComputerItem>()
  readonly images = new Map<string, ImageAt>()
  /** Revision of each item: it moves when the item is new or changed. */
  readonly revs = new Map<string, number>()
  rev = 0

  /** One line of the transcript, `offset` and `length` in bytes. */
  line(text: string, offset: number, length: number): void {
    // cheap look first: most of a transcript's weight is lines of other types
    if (!/"type":"(user|assistant)"/.test(text)) return
    let rec: Obj
    try {
      rec = obj(JSON.parse(text))
    } catch {
      return
    }
    // a subagent's own steps, in the versions that keep them in the same file
    if (rec.isSidechain === true || rec.isMeta === true) return
    const t = Date.parse(str(rec.timestamp)) || 0
    const cwd = str(rec.cwd)
    const id = str(rec.uuid)
    const content = obj(rec.message).content
    if (rec.type === 'assistant') {
      arr(content).forEach((b, i) => {
        if (b.type === 'text' && str(b.text).trim()) this.put({ id: `${id}-${i}`, t, done: true, kind: 'say', text: clipOutput(str(b.text)).text })
        else if (b.type === 'tool_use' && str(b.id)) this.put(this.call(str(b.id), str(b.name), obj(b.input), t, cwd))
      })
      return
    }
    if (rec.type !== 'user') return
    const at = (block: number, inner: number | null, b: Obj): ComputerImage | null => {
      const src = obj(b.source)
      const mime = str(src.media_type)
      if (b.type !== 'image' || src.type !== 'base64' || !/^image\/(png|jpeg|webp|gif)$/.test(mime)) return null
      const key = `${id}-${block}-${inner ?? 'x'}`
      this.images.set(key, { offset, length, block, inner })
      return { key, mime }
    }
    const sent: ComputerImage[] = []
    let said = ''
    arr(content).forEach((b, i) => {
      if (b.type === 'tool_result') {
        const images = arr(b.content).map((c, j) => at(i, j, c)).filter((x) => x !== null)
        this.result(str(b.tool_use_id), b, rec.toolUseResult, images)
        return
      }
      const img = at(i, null, b)
      if (img) sent.push(img)
      else if (b.type === 'text') said ||= str(b.text)
    })
    if (sent.length) this.put({ id, t, done: true, kind: 'say', mine: true, text: said.slice(0, 200), images: sent })
  }

  private put(item: ComputerItem): void {
    this.items.set(item.id, item)
    this.revs.set(item.id, ++this.rev)
    if (this.items.size <= MAX_ITEMS) return
    const oldest = this.items.keys().next().value!
    for (const i of this.items.get(oldest)?.images ?? []) this.images.delete(i.key)
    this.items.delete(oldest)
    this.revs.delete(oldest)
  }

  private call(id: string, tool: string, input: Obj, t: number, cwd: string): ComputerItem {
    const base = { id, t, tool, done: false }
    const path = (v: unknown) => (isAbsolute(str(v)) || !cwd ? str(v) : resolve(cwd, str(v)))
    switch (tool) {
      case 'Bash':
      case 'PowerShell':
        return { ...base, kind: 'command', command: str(input.command).slice(0, 20_000), note: str(input.description) || undefined, output: '' }
      case 'Edit':
      case 'MultiEdit':
        return { ...base, kind: 'write', path: path(input.file_path), created: false, hunks: askedHunks(input) }
      case 'Write':
        return { ...base, kind: 'write', path: path(input.file_path), created: false, hunks: [] }
      case 'NotebookEdit':
        return { ...base, kind: 'write', path: path(input.notebook_path), created: false, hunks: [] }
      case 'Read':
        return { ...base, kind: 'read', path: path(input.file_path), line: typeof input.offset === 'number' ? input.offset : undefined }
      case 'Grep':
      case 'Glob':
        return { ...base, kind: 'find', query: `${tool === 'Grep' ? 'grep' : 'ls'} ${str(input.pattern)}${input.path ? ` ${str(input.path)}` : ''}`.slice(0, 2000), output: '' }
      case 'WebSearch':
        return { ...base, kind: 'search', query: str(input.query).slice(0, 1000), links: [], text: '' }
    }
    // WebFetch, and the browsers driven by MCP (navigate, open…): any tool that goes to an address
    const url = str(input.url)
    if (parseUrl(url)) return { ...base, kind: 'page', url, text: '' }
    return { ...base, kind: 'tool', label: describeTool(tool, input), output: '' }
  }

  private result(id: string, block: Obj, extra: unknown, images: ComputerImage[]): void {
    const old = this.items.get(id)
    if (!old) return
    const raw = typeof block.content === 'string' ? block.content : arr(block.content).map((c) => str(c.text)).filter(Boolean).join('\n')
    const { text, cut } = clipOutput(plain(raw))
    const more = obj(extra)
    const done = { done: true, isError: block.is_error === true || undefined, images: images.length ? images : undefined }
    switch (old.kind) {
      case 'command':
      case 'find':
      case 'tool':
        return this.put({ ...old, ...done, output: text, cut: cut || undefined })
      case 'page':
        return this.put({ ...old, ...done, text, cut: cut || undefined })
      case 'search':
        return this.put({ ...old, ...done, text, links: searchLinks(more) })
      case 'write': {
        const hunks = hunksOf(more.structuredPatch)
        return this.put({ ...old, ...done, created: more.type === 'create', hunks: hunks.length ? hunks : old.hunks })
      }
      default:
        return this.put({ ...old, ...done })
    }
  }
}

function searchLinks(extra: Obj): ComputerLink[] {
  const out: ComputerLink[] = []
  for (const r of arr(extra.results)) {
    for (const l of arr(r.content)) if (parseUrl(str(l.url)) && out.length < 40) out.push({ url: str(l.url), title: str(l.title).slice(0, 300) })
  }
  return out
}
