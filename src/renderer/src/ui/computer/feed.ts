import type { ComputerFeed, ComputerItem } from '@shared/types'

/** What the screen knows about the agent's session: asks every second while open, tells who listens what is new. */

const EVERY_MS = 1000

export class FeedStore {
  /** By id, oldest first. */
  readonly items = new Map<string, ComputerItem>()
  root = ''
  /** The session has a transcript on this machine. */
  found = false
  /** The first answer arrived. */
  loaded = false
  private cursor: string | undefined
  private timer = 0
  private asking = false
  private closed = false
  private images = new Map<string, Promise<string | null>>()

  constructor(
    private agentId: string,
    /** `fresh` = items that came after the screen opened (the first load is history). */
    private onNew: (items: ComputerItem[], fresh: boolean) => void,
    private onReset: () => void,
  ) {}

  start(): void {
    void this.ask()
  }

  stop(): void {
    this.closed = true
    clearTimeout(this.timer)
  }

  /** Something happened (the office heard it first): ask now instead of at the next second. */
  poke(): void {
    if (this.asking || this.closed) return
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.ask(), 120)
  }

  list(): ComputerItem[] {
    return [...this.items.values()]
  }

  /** The bytes of a picture of the transcript, asked once. */
  image(key: string): Promise<string | null> {
    let p = this.images.get(key)
    if (!p) this.images.set(key, (p = window.office.computerImage(this.agentId, key).catch(() => null)))
    return p
  }

  private async ask(): Promise<void> {
    this.asking = true
    try {
      // hidden window: nothing to show, nothing to read
      if (document.visibilityState === 'visible' || !this.loaded) this.take(await window.office.computerFeed(this.agentId, this.cursor))
    } catch {
      // the agent left, or the read failed: the next second tries again
    } finally {
      this.asking = false
      if (!this.closed) this.timer = window.setTimeout(() => void this.ask(), EVERY_MS)
    }
  }

  private take(f: ComputerFeed): void {
    if (this.closed) return
    const first = !this.loaded
    const restarted = f.reset && this.items.size > 0
    if (f.reset) this.items.clear()
    if (restarted) this.images.clear()
    this.cursor = f.cursor || undefined
    this.root = f.root
    this.found = f.found
    this.loaded = true
    for (const it of f.items) this.items.set(it.id, it)
    if (restarted) this.onReset()
    if (first || restarted || f.items.length) this.onNew(f.items, !first && !f.reset)
  }
}
