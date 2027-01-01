import { randomUUID } from 'node:crypto'
import { open, stat, type FileHandle } from 'node:fs/promises'
import type { ComputerFeed } from '@shared/types'
import { TranscriptParser } from './parse'

/**
 * Follows the transcript of the agents whose computer is open. The screen asks every second
 * (computerFeed); a call with nothing new costs one stat. Nothing is kept for a screen that
 * stopped asking.
 */

/** A long session starts from its last megabytes: the screen is about now. */
const TAIL_BYTES = 16 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024
/** A reader nobody asked about for this long is dropped. */
const IDLE_MS = 60_000
/** A session with no transcript yet is looked up again after this long. */
const RETRY_MS = 2_500
/** A picture's line in the transcript: base64 of a few megabytes at most. */
const MAX_IMAGE_LINE = 48 * 1024 * 1024

export interface FeedAgent {
  id: string
  sessionId?: string
  root: string
}

class Reader {
  readonly epoch = randomUUID().slice(0, 8)
  readonly parser = new TranscriptParser()
  file: string | null = null
  private lookedAt = 0
  private offset = -1
  private rest: Buffer = Buffer.alloc(0)
  private busy: Promise<void> = Promise.resolve()
  usedAt = Date.now()

  constructor(
    readonly sessionId: string,
    private locate: (sessionId: string) => string | null,
  ) {}

  /** Reads what the CLI wrote since the last call. False when the file started over. */
  poll(): Promise<boolean> {
    const run = this.busy.then(() => this.read())
    this.busy = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async read(): Promise<boolean> {
    if (!this.file) {
      if (Date.now() - this.lookedAt < RETRY_MS) return true
      this.lookedAt = Date.now()
      this.file = this.locate(this.sessionId)
      if (!this.file) return true
    }
    const size = await stat(this.file).then(
      (s) => s.size,
      () => -1,
    )
    if (size < 0) {
      this.file = null
      return this.offset < 0
    }
    if (this.offset >= 0 && size < this.offset + this.rest.length) return false
    let skipFirst = false
    if (this.offset < 0) {
      this.offset = Math.max(0, size - TAIL_BYTES)
      // in the middle of the file: the first line is a piece of one
      skipFirst = this.offset > 0
    }
    if (size === this.offset + this.rest.length) return true
    const fh = await open(this.file, 'r')
    try {
      let at = this.offset + this.rest.length
      while (at < size) {
        const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - at))
        const { bytesRead } = await fh.read(buf, 0, buf.length, at)
        if (!bytesRead) break
        at += bytesRead
        skipFirst = this.take(buf.subarray(0, bytesRead), skipFirst)
        // the app's main process stays responsive while a long session loads
        await new Promise((r) => setImmediate(r))
      }
    } finally {
      await fh.close()
    }
    return true
  }

  /** Splits into lines by bytes, so the offsets of the pictures are exact. */
  private take(chunk: Buffer, skipFirst: boolean): boolean {
    let data = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk
    for (let nl = data.indexOf(10); nl >= 0; nl = data.indexOf(10)) {
      if (skipFirst) skipFirst = false
      else if (nl > 1) this.parser.line(data.toString('utf8', 0, nl), this.offset, nl)
      this.offset += nl + 1
      data = data.subarray(nl + 1)
    }
    // copied: a slice would hold the whole chunk
    this.rest = Buffer.from(data)
    return skipFirst
  }

  async image(key: string): Promise<string | null> {
    const at = this.parser.images.get(key)
    if (!at || !this.file || at.length > MAX_IMAGE_LINE) return null
    let fh: FileHandle | null = null
    try {
      fh = await open(this.file, 'r')
      const buf = Buffer.alloc(at.length)
      await fh.read(buf, 0, at.length, at.offset)
      const content = JSON.parse(buf.toString('utf8')).message.content[at.block]
      const src = (at.inner === null ? content : content.content[at.inner]).source
      if (!/^image\/(png|jpeg|webp|gif)$/.test(src.media_type) || !/^[A-Za-z0-9+/=\s]+$/.test(src.data)) return null
      return `data:${src.media_type};base64,${src.data}`
    } catch {
      return null
    } finally {
      await fh?.close()
    }
  }
}

export class ComputerFeeds {
  private readers = new Map<string, Reader>()

  constructor(private locate: (sessionId: string) => string | null) {}

  /** What is new since `cursor`; everything (reset) without one, or when the session changed. */
  async read(agent: FeedAgent, cursor?: string): Promise<ComputerFeed> {
    this.sweep()
    if (!agent.sessionId) return { cursor: '', reset: true, items: [], root: agent.root, found: false }
    let r = this.reader(agent.id, agent.sessionId)
    if (!(await r.poll())) {
      this.readers.delete(agent.id)
      r = this.reader(agent.id, agent.sessionId)
      await r.poll()
    }
    const [epoch, rev] = (cursor ?? '').split(':')
    const reset = epoch !== r.epoch
    const since = reset ? 0 : Number(rev) || 0
    const { items, revs } = r.parser
    return {
      cursor: `${r.epoch}:${r.parser.rev}`,
      reset,
      items: [...items.values()].filter((i) => revs.get(i.id)! > since),
      root: agent.root,
      found: r.file !== null,
    }
  }

  image(agentId: string, key: string): Promise<string | null> {
    return this.readers.get(agentId)?.image(key) ?? Promise.resolve(null)
  }

  /** The items read so far, for the files and pictures they name. */
  items(agentId: string) {
    return [...(this.readers.get(agentId)?.parser.items.values() ?? [])]
  }

  private reader(agentId: string, sessionId: string): Reader {
    let r = this.readers.get(agentId)
    if (r?.sessionId !== sessionId) this.readers.set(agentId, (r = new Reader(sessionId, this.locate)))
    r.usedAt = Date.now()
    return r
  }

  private sweep(): void {
    for (const [id, r] of this.readers) if (Date.now() - r.usedAt > IDLE_MS) this.readers.delete(id)
  }
}
