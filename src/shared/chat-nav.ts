// A navegação do Chat (beta.15): os andares como pastas na lateral, a cor de cada andar, a faixa
// das últimas rodadas, a caixa de Novidades e a paleta "Ir para…" (⌘K). Só contas, sem DOM: o
// renderer desenha. Docs: docs/prd/chat-de-bots.md ("Layout").

import { shortDuration, triggerLabel, usd } from './bots-view'
import type { BotState } from './bots-view'
import { BOT_GROUND_FLOOR, BOT_RUN_STATUS_LABEL, type Bot, type BotRun, type BotRunStatus, type Channel } from './types'

// ---------- floor colors ----------

/** The ground floor has no brand: a quiet lilac gray. */
export const GROUND_FLOOR_COLOR = '#9a98b4'

/** Floors without a brand color take one of these, by their place in the elevator. */
export const FLOOR_PALETTE = ['#5b9cf0', '#3ecf8e', '#c678dd', '#2bb3c0', '#f5a524', '#ef5b5b', '#e58fb5', '#a3c94f'] as const

const HEX = /^#[0-9a-f]{6}$/i

/** The floor's color: its brand color, else one from the palette; a floor that is gone is gray. */
export function floorColor(projects: readonly { id: string; brandColor?: string }[], floorId: string): string {
  if (floorId === BOT_GROUND_FLOOR) return GROUND_FLOOR_COLOR
  const i = projects.findIndex((p) => p.id === floorId)
  if (i < 0) return GROUND_FLOOR_COLOR
  const brand = projects[i].brandColor
  return brand && HEX.test(brand) ? brand.toLowerCase() : FLOOR_PALETTE[i % FLOOR_PALETTE.length]
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function luminance([r, g, b]: [number, number, number]): number {
  const ch = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

/** WCAG 2.x contrast ratio between two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(rgb(a))
  const lb = luminance(rgb(b))
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const hex2 = (v: number) => Math.round(v).toString(16).padStart(2, '0')

/**
 * The color mixed with white until it reaches `min` against `bg` (3:1 for icons and dots, 4.5:1
 * for text). A dark brand (navy, forest green) stays its hue and still shows on the dark Chat.
 */
export function readableOn(color: string, bg: string, min = 3): string {
  if (!HEX.test(color) || !HEX.test(bg)) return color
  const base = rgb(color)
  for (let step = 0; step <= 20; step++) {
    const k = step / 20
    const mixed = base.map((c) => c + (255 - c) * k) as [number, number, number]
    const hex = `#${mixed.map(hex2).join('')}`
    if (contrastRatio(hex, bg) >= min) return hex
  }
  return '#ffffff'
}

// ---------- the sidebar's floors ----------

export interface FloorSection<B, C> {
  id: string
  name: string
  bots: B[]
  channels: C[]
  /** Hidden bots of the floor (shown only with "Mostrar escondidos"). */
  hidden: number
}

/**
 * Every floor as a folder, in elevator order, with its bots (already sorted by the caller) and
 * channels. Bots on a floor that is gone get a folder at the end, so they never vanish.
 */
export function floorSections<B extends Pick<Bot, 'floor' | 'hidden'>, C extends Pick<Channel, 'floor'>>(
  floors: readonly { id: string; name: string }[],
  bots: readonly B[],
  channels: readonly C[],
  showHidden = false,
): FloorSection<B, C>[] {
  const out: FloorSection<B, C>[] = floors.map((f) => ({ id: f.id, name: f.name, bots: [], channels: [], hidden: 0 }))
  const byId = new Map(out.map((s) => [s.id, s]))
  const lost = (id: string) => {
    let s = byId.get(id)
    if (!s) {
      s = { id, name: 'Andar removido', bots: [], channels: [], hidden: 0 }
      byId.set(id, s)
      out.push(s)
    }
    return s
  }
  for (const b of bots) {
    const s = lost(b.floor)
    if (b.hidden) s.hidden++
    if (!b.hidden || showHidden) s.bots.push(b)
  }
  for (const c of channels) lost(c.floor).channels.push(c)
  return out
}

/** Only the floors with something in them: a floor without bots is not listed (the user's call). */
export function withBots<S extends Pick<FloorSection<unknown, unknown>, 'bots' | 'channels' | 'hidden'>>(sections: readonly S[]): S[] {
  return sections.filter((s) => s.bots.length > 0 || s.hidden > 0 || s.channels.length > 0)
}

/** A folder starts closed when it has nothing in it; the player's choice wins after that. */
export function folderOpen(saved: Readonly<Record<string, boolean>>, key: string, empty: boolean): boolean {
  return saved[key] ?? !empty
}

// ---------- the runs strip ----------

export interface RunCell {
  id: string
  status: BotRunStatus
  /** When it ended (or started, while it runs). */
  at: number
  /** The square's tooltip and accessible name. */
  label: string
  threadId: string
  itemId: string
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayTime = (t: number) => {
  const d = new Date(t)
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The newest `max` runs as squares, oldest on the left. Says what every bot has (when, what
 * started it, how it went, time and cost), never numbers of one kind of report.
 */
export function runCells(runs: readonly BotRun[], max = 12): RunCell[] {
  return runs
    .slice(0, max)
    .reverse()
    .map((r) => {
      const at = r.endedAt ?? r.startedAt
      const bits = [dayTime(r.startedAt), triggerLabel(r.trigger), BOT_RUN_STATUS_LABEL[r.status]]
      if (r.durationMs) bits.push(shortDuration(r.durationMs))
      if (r.costUsd) bits.push(usd(r.costUsd))
      if (r.error && (r.status === 'failed' || r.status === 'skipped')) bits.push(r.error.length > 120 ? `${r.error.slice(0, 119)}…` : r.error)
      return { id: r.id, status: r.status, at, label: bits.join(' · '), threadId: r.threadId, itemId: r.itemId }
    })
}

/** "8 de 10 prontas · 2 falharam": how the shown runs went. */
export function runsSummary(cells: readonly Pick<RunCell, 'status'>[]): string {
  if (!cells.length) return ''
  const count = (s: BotRunStatus) => cells.filter((c) => c.status === s).length
  const ok = count('ok')
  const failed = count('failed')
  const parts = [`${ok} de ${cells.length} ${ok === 1 ? 'pronta' : 'prontas'}`]
  if (failed) parts.push(failed === 1 ? '1 falhou' : `${failed} falharam`)
  const live = count('running') + count('waiting')
  if (live) parts.push(`${live} agora`)
  return parts.join(' · ')
}

// ---------- Novidades (inbox) ----------

export type InboxFilter = 'all' | 'unread' | 'waiting' | 'running' | 'failed'

export const INBOX_FILTERS: readonly InboxFilter[] = ['all', 'unread', 'waiting', 'running', 'failed']

export const INBOX_FILTER_LABEL: Record<InboxFilter, string> = {
  all: 'Tudo',
  unread: 'Não lidas',
  waiting: 'Esperando você',
  running: 'Rodando agora',
  failed: 'Com erro',
}

/** One thread as the inbox sees it. */
export interface InboxRow {
  id: string
  kind: 'bot' | 'channel'
  floor: string
  /** Newest activity: its last message or its last run. */
  t: number
  state: BotState
  unread: number
}

export function inboxMatches(row: Pick<InboxRow, 'state' | 'unread'>, filter: InboxFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'unread':
      return row.unread > 0
    case 'waiting':
      return row.state === 'waiting'
    case 'running':
      return row.state === 'working'
    case 'failed':
      return row.state === 'failed'
  }
}

export function inboxCounts(rows: readonly Pick<InboxRow, 'state' | 'unread'>[]): Record<InboxFilter, number> {
  const out = { all: 0, unread: 0, waiting: 0, running: 0, failed: 0 } as Record<InboxFilter, number>
  for (const r of rows) for (const f of INBOX_FILTERS) if (inboxMatches(r, f)) out[f]++
  return out
}

/** What needs you first (waiting for a yes), then the newest. */
export function sortInbox<T extends Pick<InboxRow, 'state' | 't'>>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || b.t - a.t)
}

// ---------- "Ir para…" (⌘K) ----------

/** Lowercase, no accents, spaces squeezed: "Atenção" and "atencao" match. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * How well `query` finds `name` (0 = it does not). The name's start beats a word's start, which
 * beats the middle; `extra` (the floor's name) only finds, never ranks high.
 */
export function matchScore(name: string, query: string, extra = ''): number {
  const q = fold(query).replace(/^#/, '')
  if (!q) return 1
  const n = fold(name).replace(/^#/, '')
  const words = q.split(' ')
  const hay = `${n} ${fold(extra)}`
  if (!words.every((w) => hay.includes(w))) return 0
  if (n.startsWith(q)) return 100
  if (n.split(/[\s\-_/]+/).some((w) => w.startsWith(q))) return 80
  if (n.includes(q)) return 60
  if (words.every((w) => n.includes(w))) return 40
  return 20
}
