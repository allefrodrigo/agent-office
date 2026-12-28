// "Liberar RAM" and "Liberar CPU" (what weighs on this machine) and the GitHub window (open issues and PRs).

/** An office agent with nothing to do whose Claude Code still runs. */
export interface IdleSession {
  agentId: string
  name: string
  /** Its CLI and everything below it (MCP servers…), in bytes; missing where unknown. */
  mem?: number
}

/** An installed app that is open, with all its processes. macOS only. */
export interface OpenApp {
  /** The .app folder. */
  path: string
  name: string
  mem: number
  /** % of the whole machine, one decimal. */
  cpu: number
}

/** An office agent at work, with everything its CLI runs (tests, builds…). */
export interface WorkingSession {
  agentId: string
  name: string
  /** % of the whole machine; missing where unknown. */
  cpu?: number
}

export interface MachineView {
  idle: IdleSession[]
  /** The busiest first. */
  working: WorkingSession[]
  /** The ones holding most memory, the biggest first. */
  apps: OpenApp[]
  /** The ones using most CPU, the busiest first. */
  busyApps: OpenApp[]
}

/** A github.com repository of a floor or of an agent's folder. */
export interface GithubRepo {
  /** "owner/name" */
  slug: string
  /** ProjectFloor ids whose folder is this repo. */
  floors: string[]
}

export interface GithubItem {
  number: number
  title: string
  url: string
  author: string
  /** ms */
  updatedAt: number
  labels: string[]
}

export interface GithubPr extends GithubItem {
  branch: string
  draft: boolean
  review?: 'approved' | 'changes' | 'required'
  checks?: 'ok' | 'fail' | 'pending'
}

/** Open issues and PRs of one repository; each side may fail on its own (a repo with issues turned off). */
export interface GithubView {
  slug: string
  /** When it was read (ms). */
  at: number
  issues: GithubItem[]
  prs: GithubPr[]
  issuesError?: string
  prsError?: string
}

/** Items read per list; the window says when there may be more. */
export const GITHUB_MAX = 100
