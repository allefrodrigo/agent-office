// Escritórios pareados: what one Agent Office shows to another (docs/prd/escritorios-pareados.md).

import type { AgentSummary } from './agents'
import type { PermissionRequest } from './conversation'
import type { SquadInfo } from './squads'

/** What a paired computer may do in this office. Phase 1 only shows; talking and commanding come later. */
export type RemoteLevel = 'off' | 'view'

/** A floor as another computer sees it: never the folder. */
export interface RemoteFloor {
  /** ProjectFloor.id, or 'terreo'. */
  id: string
  name: string
  logo?: string
  brandColor?: string
  uniform?: boolean
}

/** A permission request, without the command or the files: answering is up to its own computer. */
export interface RemoteRequest {
  id: string
  agentId: string
  kind: PermissionRequest['kind']
  title: string
  createdAt: number
}

export interface RemoteResult {
  id: string
  agentId: string
  text: string
  isError: boolean
  createdAt: number
}

/** The part of an office another computer sees. An agent's `cwd` and `project` are both its RemoteFloor.id. */
export interface RemoteOffice {
  floors: RemoteFloor[]
  squads: SquadInfo[]
  agents: AgentSummary[]
  requests: RemoteRequest[]
  results: RemoteResult[]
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
