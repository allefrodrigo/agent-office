import { describe, expect, it } from 'vitest'
import {
  contrastRatio,
  floorColor,
  floorSections,
  folderOpen,
  fold,
  FLOOR_PALETTE,
  GROUND_FLOOR_COLOR,
  inboxCounts,
  inboxMatches,
  matchScore,
  readableOn,
  runCells,
  runsSummary,
  sortInbox,
  withBots,
  type InboxRow,
} from '../src/shared/chat-nav'
import type { BotRun } from '../src/shared/types'

const SIDE = '#16171b'

describe('floorColor', () => {
  const projects = [
    { id: 'a', brandColor: '#2B43A1' },
    { id: 'b' },
    { id: 'c', brandColor: 'laranja' },
  ]
  it('uses the brand color, lowercased', () => {
    expect(floorColor(projects, 'a')).toBe('#2b43a1')
  })
  it('falls back to the palette by elevator order (also for a bad brand color)', () => {
    expect(floorColor(projects, 'b')).toBe(FLOOR_PALETTE[1])
    expect(floorColor(projects, 'c')).toBe(FLOOR_PALETTE[2])
  })
  it('gives the ground floor and a floor that is gone the quiet gray', () => {
    expect(floorColor(projects, 'terreo')).toBe(GROUND_FLOOR_COLOR)
    expect(floorColor(projects, 'sumiu')).toBe(GROUND_FLOOR_COLOR)
  })
})

describe('readableOn', () => {
  it('keeps a color that already shows', () => {
    expect(readableOn('#ffd500', SIDE)).toBe('#ffd500')
  })
  it('lightens a dark brand until it reaches the ratio, keeping its hue', () => {
    const navy = '#2b43a1'
    expect(contrastRatio(navy, SIDE)).toBeLessThan(3)
    const out = readableOn(navy, SIDE, 3)
    expect(contrastRatio(out, SIDE)).toBeGreaterThanOrEqual(3)
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(out.slice(i, i + 2), 16))
    expect(b).toBeGreaterThan(r)
    expect(b).toBeGreaterThan(g)
  })
  it('reaches 4.5:1 for text', () => {
    expect(contrastRatio(readableOn('#0f8a34', SIDE, 4.5), SIDE)).toBeGreaterThanOrEqual(4.5)
  })
  it('leaves a malformed color alone', () => {
    expect(readableOn('red', SIDE)).toBe('red')
  })
})

describe('floorSections', () => {
  const floors = [
    { id: 'terreo', name: 'Térreo' },
    { id: 'p1', name: 'Foodwise' },
  ]
  const bots = [
    { id: 'b1', floor: 'p1', hidden: false },
    { id: 'b2', floor: 'p1', hidden: true },
    { id: 'b3', floor: 'velho', hidden: false },
  ]
  const channels = [{ id: 'c1', floor: 'p1' }]

  it('lists every floor in elevator order, even the empty ones', () => {
    const s = floorSections(floors, bots, channels)
    expect(s.map((x) => x.id)).toEqual(['terreo', 'p1', 'velho'])
    expect(s[0]).toMatchObject({ bots: [], channels: [], hidden: 0 })
  })
  it('keeps hidden bots out unless asked, and counts them', () => {
    const [, p1] = floorSections(floors, bots, channels)
    expect(p1.bots.map((b) => b.id)).toEqual(['b1'])
    expect(p1.hidden).toBe(1)
    expect(p1.channels.map((c) => c.id)).toEqual(['c1'])
    expect(floorSections(floors, bots, channels, true)[1].bots.map((b) => b.id)).toEqual(['b1', 'b2'])
  })
  it('gives bots on a floor that is gone a folder of their own', () => {
    const lost = floorSections(floors, bots, channels).at(-1)
    expect(lost).toMatchObject({ id: 'velho', name: 'Andar removido' })
    expect(lost?.bots.map((b) => b.id)).toEqual(['b3'])
  })
})

describe('withBots', () => {
  it('drops the floors without bots, keeping one with only hidden bots or a channel', () => {
    const s = [
      { id: 'vazio', bots: [], channels: [], hidden: 0 },
      { id: 'com-bot', bots: [{}], channels: [], hidden: 0 },
      { id: 'escondido', bots: [], channels: [], hidden: 1 },
      { id: 'canal', bots: [], channels: [{}], hidden: 0 },
    ]
    expect(withBots(s).map((x) => x.id)).toEqual(['com-bot', 'escondido', 'canal'])
  })
})

describe('folderOpen', () => {
  it('opens a folder with something in it and closes an empty one', () => {
    expect(folderOpen({}, 'p1', false)).toBe(true)
    expect(folderOpen({}, 'p1', true)).toBe(false)
  })
  it("follows the player's choice", () => {
    expect(folderOpen({ p1: false }, 'p1', false)).toBe(false)
    expect(folderOpen({ p1: true }, 'p1', true)).toBe(true)
  })
})

const run = (id: string, status: BotRun['status'], startedAt: number, extra: Partial<BotRun> = {}): BotRun => ({
  id,
  trigger: { kind: 'manual' },
  startedAt,
  endedAt: status === 'running' ? undefined : startedAt + 30_000,
  status,
  steps: 9,
  threadId: 'bot-1',
  itemId: `item-${id}`,
  ...extra,
})

describe('runCells', () => {
  const t = new Date(2026, 11, 14, 12, 0).getTime()
  const runs = [run('r3', 'failed', t + 2, { error: 'API 503' }), run('r2', 'ok', t + 1, { costUsd: 0.02, durationMs: 29_000 }), run('r1', 'skipped', t)]

  it('puts the oldest on the left and keeps the newest `max`', () => {
    expect(runCells(runs).map((c) => c.id)).toEqual(['r1', 'r2', 'r3'])
    expect(runCells(runs, 2).map((c) => c.id)).toEqual(['r2', 'r3'])
  })
  it('says when, what started it, how it went, time and cost, and the error', () => {
    const [, ok, failed] = runCells(runs)
    expect(ok.label).toBe('14/12 12:00 · Rodar agora · pronto · 29s · US$ 0,02')
    expect(failed.label).toContain('falhou')
    expect(failed.label).toContain('API 503')
    expect(ok).toMatchObject({ threadId: 'bot-1', itemId: 'item-r2' })
  })
  it('summarizes without assuming what the bot reports', () => {
    expect(runsSummary(runCells(runs))).toBe('1 de 3 pronta · 1 falhou')
    expect(runsSummary([{ status: 'ok' }, { status: 'ok' }, { status: 'running' }])).toBe('2 de 3 prontas · 1 agora')
    expect(runsSummary([])).toBe('')
  })
})

describe('inbox', () => {
  const rows: InboxRow[] = [
    { id: 'a', kind: 'bot', floor: 'p1', t: 10, state: 'idle', unread: 2 },
    { id: 'b', kind: 'bot', floor: 'p1', t: 30, state: 'failed', unread: 0 },
    { id: 'c', kind: 'bot', floor: 'p2', t: 5, state: 'waiting', unread: 1 },
    { id: 'd', kind: 'channel', floor: 'p2', t: 20, state: 'idle', unread: 0 },
    { id: 'e', kind: 'bot', floor: 'p2', t: 1, state: 'working', unread: 0 },
  ]
  it('counts each tab', () => {
    expect(inboxCounts(rows)).toEqual({ all: 5, unread: 2, waiting: 1, running: 1, failed: 1 })
  })
  it('filters by tab', () => {
    expect(rows.filter((r) => inboxMatches(r, 'unread')).map((r) => r.id)).toEqual(['a', 'c'])
    expect(rows.filter((r) => inboxMatches(r, 'running')).map((r) => r.id)).toEqual(['e'])
  })
  it('puts what waits for you first, then the newest', () => {
    expect(sortInbox(rows).map((r) => r.id)).toEqual(['c', 'b', 'd', 'a', 'e'])
  })
})

describe('matchScore', () => {
  it('ignores case and accents', () => {
    expect(fold('  Atenção  Já ')).toBe('atencao ja')
    expect(matchScore('Revisão de PR', 'revisao')).toBeGreaterThan(0)
  })
  it("ranks the name's start over a word's start over the middle", () => {
    const start = matchScore('Vigia da API', 'vig')
    const word = matchScore('Vigia da API', 'api')
    const middle = matchScore('Vigia da API', 'gia')
    expect(start).toBeGreaterThan(word)
    expect(word).toBeGreaterThan(middle)
    expect(middle).toBeGreaterThan(0)
  })
  it('finds by the floor name, ranked low', () => {
    const byFloor = matchScore('Vigia da API', 'foodwise', 'Foodwise')
    expect(byFloor).toBeGreaterThan(0)
    expect(byFloor).toBeLessThan(matchScore('Foodwise bot', 'foodwise'))
  })
  it('needs every word', () => {
    expect(matchScore('Vigia da API', 'vigia ticket')).toBe(0)
    expect(matchScore('Do atendimento ao ticket', 'atend ticket')).toBeGreaterThan(0)
  })
  it('lets "#canal" find a channel and matches everything with no query', () => {
    expect(matchScore('#foodwise', '#food')).toBe(100)
    expect(matchScore('qualquer', '')).toBe(1)
  })
})
