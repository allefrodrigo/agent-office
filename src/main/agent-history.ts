import type { AgentSummary, Bot, HistoryEntry, Ledger, ProjectFloor } from '@shared/types'

// Everyone who worked in the office, for the "Agentes e bots" tab of the Central de resume. The cost book
// already keeps who each agent was after it leaves; its account switches say which conversation was the last.

export interface HistorySources {
  ledger: Ledger
  /** Agents in the office now. */
  agents: AgentSummary[]
  bots: Bot[]
  /** The office agents a bot ran on: they show as the bot, not one by one. */
  botAgents(botId: string): string[]
  projects: Pick<ProjectFloor, 'id' | 'cwd'>[]
}

/** The last conversation of an agent that left. */
export function lastSession(ledger: Ledger, agentId: string): string | undefined {
  return ledger.switches.findLast((s) => s.agentId === agentId)?.sessionId
}

/** What each agent id spent, over every folder and day. */
export function spentByAgent(ledger: Ledger): Map<string, number> {
  const spent = new Map<string, number>()
  for (const days of Object.values(ledger.days))
    for (const day of Object.values(days)) for (const [id, a] of Object.entries(day.agents)) spent.set(id, (spent.get(id) ?? 0) + a.costUsd)
  return spent
}

/** Newest first. Orchestrators stay out (their squad calls them), and so do the terminal's sessions. */
export function agentHistory(src: HistorySources): HistoryEntry[] {
  const { ledger } = src
  const spent = spentByAgent(ledger)
  const here = new Map(src.agents.filter((a) => a.source === 'office').map((a) => [a.id, a]))
  const ofBots = new Set<string>()
  const out: HistoryEntry[] = []
  for (const b of src.bots) {
    const ids = [...new Set([...src.botAgents(b.id), ...(b.agentId ? [b.agentId] : [])])]
    for (const id of ids) ofBots.add(id)
    const live = [...here.values()].find((a) => a.bot === b.id)
    if (live) ofBots.add(live.id)
    const cwd = src.projects.find((p) => p.id === b.floor)?.cwd ?? b.cwd
    out.push({
      kind: 'bot',
      id: b.id,
      name: b.name,
      look: b.look,
      ...(cwd ? { cwd } : {}),
      lastAt: Math.max(b.createdAt, b.runs[0]?.startedAt ?? 0, ...ids.map((id) => ledger.agents[id]?.lastAt ?? 0)),
      spentUsd: ids.reduce((n, id) => n + (spent.get(id) ?? 0), 0),
      ...(live ? { officeId: live.id } : {}),
    })
  }
  for (const id of new Set([...Object.keys(ledger.agents), ...here.keys()])) {
    const now = here.get(id)
    const was = ledger.agents[id]
    if (ofBots.has(id) || now?.bot || was?.category || (now ?? was)?.role === 'orchestrator') continue
    const who = now ?? was
    const look = now?.look ?? was?.look
    out.push({
      kind: 'agent',
      id,
      name: who.name,
      ...(look ? { look } : {}),
      cwd: who.cwd,
      lastAt: Math.max(was?.lastAt ?? 0, now?.lastTurnAt ?? 0, now?.createdAt ?? 0),
      spentUsd: spent.get(id) ?? 0,
      ...(now ? { officeId: id } : {}),
    })
  }
  return out.sort((a, b) => b.lastAt - a.lastAt)
}
