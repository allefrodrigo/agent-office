// Escritórios pareados: what one Agent Office shows to another (docs/prd/escritorios-pareados.md).

import type { AgentSummary, Look } from './agents'
import type { AskQuestion, LogEntry, PermissionRequest } from './conversation'
import type { SquadInfo } from './squads'

/**
 * What a paired computer may do in this office, each one on top of the last:
 * view = see the floors; talk = read an agent's log, message it and stop it;
 * command = hire, answer permissions, commit and dismiss. It is only ever raised on this computer's own screen.
 */
export type RemoteLevel = 'off' | 'view' | 'talk' | 'command'

/** What a request asks, for a computer that may answer it. Texts are for reading: nothing here is run. */
export interface RemoteAsk {
  toolName: string
  /** The command, the diff or the content, as text. */
  detail: string
  /** `detail` or the plan did not fit: it can only be denied from afar. */
  cut?: boolean
  questions?: AskQuestion[]
  plan?: string
  reason?: string
  context?: string
  /** A helper of the agent asked; what it is doing, or ''. */
  subagent?: string
}

/** A floor as another computer sees it: never the folder. */
export interface RemoteFloor {
  /** ProjectFloor.id, or 'terreo'. */
  id: string
  name: string
  logo?: string
  brandColor?: string
  uniform?: boolean
}

/** A permission request. The command and the files only go to a computer that may answer (`ask`). */
export interface RemoteRequest {
  id: string
  agentId: string
  kind: PermissionRequest['kind']
  title: string
  createdAt: number
  ask?: RemoteAsk
}

export interface RemoteResult {
  id: string
  agentId: string
  text: string
  isError: boolean
  createdAt: number
  /** The files it changed, for a computer that may talk. The list itself comes on request. */
  changes?: { count: number; committed?: string; discarded?: boolean }
}

/** The part of an office another computer sees. An agent's `cwd` and `project` are both its RemoteFloor.id. */
export interface RemoteOffice {
  floors: RemoteFloor[]
  squads: SquadInfo[]
  agents: AgentSummary[]
  requests: RemoteRequest[]
  results: RemoteResult[]
  /** What this computer may do there. */
  level: RemoteLevel
  /** Agents that take no orders from afar: bots, and whoever runs without asking anything. */
  closed: string[]
}

/** What changed in a RemoteOffice since the last message. */
export interface RemotePatch {
  /** First message of a connection: whatever was known before is gone. */
  full?: boolean
  floors?: RemoteFloor[]
  squads?: SquadInfo[]
  /** New and changed agents. */
  agents?: AgentSummary[]
  /** Agents that left (or whose floor is hidden now). */
  gone?: string[]
  /** The whole list, when it changed. */
  requests?: RemoteRequest[]
  results?: RemoteResult[]
  level?: RemoteLevel
  closed?: string[]
}

/** Where a player stands. `floor` is a RemoteFloor.id of the office it is in. */
export interface RemotePresence {
  floor: string
  x: number
  z: number
  /** Direction it faces (0 = +z). */
  angle: number
  name: string
  look: Look
}

/** News of the log of the agent whose window is open. `full` = it starts over. */
export interface RemoteLog {
  agentId: string
  full?: boolean
  entries: LogEntry[]
}

/**
 * How the connection to a paired computer is going:
 * off = its floors are not shown here; offline = the computer does not answer (off, asleep or
 * out of the tailnet); closed = it answers, but the Agent Office there is closed or paused;
 * denied = it does not show anything to this computer; outdated = the versions do not talk.
 */
export type PeerLink = 'off' | 'connecting' | 'online' | 'offline' | 'closed' | 'denied' | 'outdated'

/** A paired computer. */
export interface Peer {
  id: string
  name: string
  /** process.platform over there. */
  platform: string
  pairedAt: number
  /** What it may do here. */
  level: RemoteLevel
  /** The floors of this office it sees (ProjectFloor.id or 'terreo'). A new floor starts hidden. */
  floors: string[]
  /** Show its floors in this office. */
  watch: boolean
  link: PeerLink
  /** It is looking at this office right now. */
  watching: boolean
}

/** Settings of a paired computer the player can change. */
export type PeerPatch = Partial<Pick<Peer, 'level' | 'floors' | 'watch'>>

/** This computer's Tailscale, as last read. */
export interface TailscaleInfo {
  /** missing = not installed; login = signed out (or its key expired); stopped = off; ready = connected. */
  state: 'unknown' | 'missing' | 'login' | 'stopped' | 'ready'
  /** Publishing the port failed: what to tell the player. */
  error?: string
  /** A Tailscale page that solves the error. */
  link?: string
}

/** Another computer of the same owner on the tailnet. */
export interface TailnetDevice {
  address: string
  name: string
  os: string
  online: boolean
}

/** "Aceitar um computador" is open: the code on the screen, then who used it. */
export interface PairingOffer {
  code: string
  /** When the code stops working (ms). */
  until: number
  /** Someone typed the right code and waits for the player's yes. `share` = it offers its own floors too. */
  guest?: { name: string; platform: string; device?: string; share: boolean }
}

export interface RemoteState {
  /** How this computer introduces itself. */
  name: string
  /** "Pausar acesso remoto": nobody gets in, pairings stay. */
  paused: boolean
  /** The system vault can keep this computer's key; without it there is no pairing. */
  vault: boolean
  tailscale: TailscaleInfo
  peers: Peer[]
  offer: PairingOffer | null
}
