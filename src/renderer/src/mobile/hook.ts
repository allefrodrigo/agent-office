import type { State } from '../state'
import type { SettingsTab } from '../ui/modals'

/** What main.ts lets the phone's bar and menu open. On the computer nobody mounts it. */
export interface OfficeActions {
  ui: HTMLElement
  state: State
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
  onFloor(cb: () => void): void
  openItem(agentId: string, itemId?: string): void
  /** Leaves the open card for later: it waits in the inbox. */
  closeItem(): void
  openAgent(id: string): void
  focusAgent(id: string): void
  /** The agent whose window is open. */
  showing(): string | null
  newAgent(): void
  /** Opens or closes the inbox. */
  inbox(): void
  chat(threadId?: string): void
  board(): void
  meeting(): void
  /** null = the floor has no studio now. */
  studio(): (() => void) | null
  /** null = the CRM is off. */
  crm(): (() => void) | null
  reports(): void
  backstage(): void
  github(): void
  resume(): void
  routines(): void
  coffee(): void
  skull(): void
  radio(): void
  settings(tab?: SettingsTab): void
  about(): void
  goHome(): void
  /** The camera over the whole team, instead of beside the player. */
  overview(): void
  /** Lights on or off; returns whether it is night. */
  night(): boolean
  counts(): { chat: number; crm: number; review: number; inbox: number }
  onCounts(cb: () => void): void
}

export const mobileHook: {
  mount: ((a: OfficeActions) => void) | null
  /** The player looks at something else than the office: an agent that arrives waits in the inbox. */
  away(): boolean
} = { mount: null, away: () => false }
