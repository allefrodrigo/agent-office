import { existsSync } from 'node:fs'
import type { AgentSummary, GitBranch, OfficeEvent } from '@shared/types'
import { branchOf, guessFrom } from './git'
import { log } from './log'

const EVERY_MS = 10_000
/** A new agent or a finished turn reads again after this pause (events come in bursts). */
const POKE_MS = 800

/** The part of the AgentManager BranchWatch uses. */
export interface BranchHost {
  list(): AgentSummary[]
  setGit(agentId: string, git: GitBranch | undefined): void
  setWorktreeFrom(agentId: string, from: string): void
}

/**
 * Reads the git branch of every agent's folder (its worktree, when it has one) every few
 * seconds and puts it on the agent, so the roster and the badge show where each one works
 * and whether that branch is on GitHub. Agents sharing a folder share one read. Only reads.
 */
export class BranchWatch {
  private timer: NodeJS.Timeout | null = null
  private poked: NodeJS.Timeout | null = null
  private running = false
  private again = false
  /** Agents whose copy's origin was already guessed (found or not). */
  private guessed = new Set<string>()
  /** Last status seen per agent: a turn that ends may have switched branch or pushed. */
  private status = new Map<string, AgentSummary['status']>()

  constructor(private host: BranchHost) {}

  start(): void {
    if (this.timer) return
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), EVERY_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.poked) clearTimeout(this.poked)
    this.timer = this.poked = null
  }

  /** Feed of the manager's events: reads soon after a new agent or the end of a turn. */
  onEvent(e: OfficeEvent): void {
    if (e.type === 'agent:removed') {
      this.status.delete(e.agentId)
      this.guessed.delete(e.agentId)
      return
    }
    if (e.type !== 'agent:upsert') return
    const before = this.status.get(e.agent.id)
    this.status.set(e.agent.id, e.agent.status)
    const busy = (s?: AgentSummary['status']) => s === 'working' || s === 'starting' || s === 'waiting'
    const ended = busy(before) && !busy(e.agent.status)
    if (before === undefined || ended) this.poke()
  }

  private poke(): void {
    if (!this.timer || this.poked) return
    this.poked = setTimeout(() => {
      this.poked = null
      void this.refresh()
    }, POKE_MS)
  }

  async refresh(): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    try {
      const agents = this.host.list()
      const reads = new Map<string, Promise<GitBranch | null>>()
      const read = (folder: string) => {
        let r = reads.get(folder)
        if (!r) reads.set(folder, (r = existsSync(folder) ? branchOf(folder).catch(() => null) : Promise.resolve(null)))
        return r
      }
      for (const a of agents) {
        const folder = a.worktree?.path ?? a.cwd
        if (!folder) continue
        this.host.setGit(a.id, (await read(folder)) ?? undefined)
        if (a.worktree && !a.worktree.from && !this.guessed.has(a.id)) {
          this.guessed.add(a.id)
          const from = await guessFrom(a.worktree).catch(() => undefined)
          if (from) this.host.setWorktreeFrom(a.id, from)
        }
      }
    } catch (err) {
      log.warn('branches: não consegui ler os branches dos agentes', err)
    } finally {
      this.running = false
      if (this.again) {
        this.again = false
        this.poke()
      }
    }
  }
}
