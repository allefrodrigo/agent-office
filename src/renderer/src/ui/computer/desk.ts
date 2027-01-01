import type { AgentSummary, ComputerEntry, ComputerItem } from '@shared/types'
import type { FeedStore } from './feed'
import type { Win } from './windows'

/** What each app of the desktop gets from the shell. */
export interface Desk {
  readonly agentId: string
  readonly feed: FeedStore
  /** For the texts of the system ("Mostrar no Finder"). */
  readonly platform: string
  agent(): AgentSummary | undefined
  /** Files changed in the folder, as last read. */
  changes(): ComputerEntry[]
  /** Opens a file in the window that shows it. */
  openFile(path: string): void
  /** Opens an address in the agent's browser. */
  openLink(url: string): void
  /** On the player's own computer. */
  reveal(path: string, where: 'folder' | 'editor'): void
  copy(text: string, done: string): void
}

/** A window of the desktop and what it does with the agent's work. */
export interface DeskApp {
  readonly win: Win
  /** The feed moved: `items` are new or changed. */
  update(items: ComputerItem[]): void
  /**
   * Shows this item and returns where the agent's mouse goes. `live`: it is happening now, so the
   * window follows it; without it the window only answers where the mouse should be.
   */
  show(item: ComputerItem, live: boolean): HTMLElement | null
  /** Another conversation (or /clear): start over. */
  reset(): void
}

/** "src/ui/app.ts" inside the agent's folder, else the whole path. */
export function shortPath(root: string, path: string): string {
  const r = root.replace(/[\\/]+$/, '')
  return path.startsWith(r + '/') || path.startsWith(r + '\\') ? path.slice(r.length + 1) : path
}

export const clockOf = (t: number): string => (t ? new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '')

export function sizeOf(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`
}

/** "Error invoking remote method 'x': Error: texto" → "texto" */
export const errorText = (err: unknown): string => String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
