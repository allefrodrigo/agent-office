import { ipcMain } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { isSessionId, lastPermissionMode, openInTerminal, recentSessions, sessionEntry, transcript } from '../sessions'
import { worktreeFromPath } from '../git'
import { agentHistory, lastSession, spentByAgent } from '../agent-history'
import type { ReturningAgent } from '../agents/types'
import { isDir } from '../squads'
import { cleanThreadId } from '../validate'
import { id, type IpcContext } from './context'
import type { AgentSummary, CalledBack, OfficePermissionMode } from '@shared/types'

const RESUMABLE_MODES: readonly OfficePermissionMode[] = ['default', 'acceptEdits', 'auto']

/** The conversation is on disk and its folder still exists. */
async function canRecall(sessionId: string): Promise<boolean> {
  const entry = await sessionEntry(sessionId).catch(() => null)
  return !!entry?.cwd && isDir(entry.cwd)
}

/** Resume center: recent Claude Code sessions, recall and open in the terminal. */
export function registerSessionsIpc(ctx: IpcContext): void {
  const { store, manager, bots, botStore, defaultBrain } = ctx
  ipcMain.handle('office:listSessions', () => recentSessions())
  const recall = async (sessionId: unknown, as?: ReturningAgent): Promise<AgentSummary> => {
    if (!isSessionId(sessionId)) throw new Error('ID de sessão inválido.')
    const entry = await sessionEntry(sessionId)
    if (!entry) throw new Error('Não achei essa sessão no disco.')
    if (!entry.cwd || !existsSync(entry.cwd) || !statSync(entry.cwd).isDirectory()) {
      throw new Error(`A pasta dessa sessão não existe mais${entry.cwd ? `: ${entry.cwd}` : '.'}`)
    }
    const { log, model, helpers } = await transcript(sessionId).catch(() => ({ log: [], model: undefined, helpers: [] }))
    // A session that ran in an agent's worktree comes back on the project's floor, in that copy.
    const isolated = await worktreeFromPath(entry.cwd)
    // It comes back as free as it was.
    // "Sem pedir nada" and plan mode don't carry over: those the player picks again on purpose.
    const saved = await lastPermissionMode(sessionId)
    const permissionMode = RESUMABLE_MODES.find((m) => m === saved) ?? store.settings.defaultPermissionMode
    return manager.recall(
      sessionId,
      isolated?.cwd ?? entry.cwd,
      log,
      {
        // keep the model the conversation was using
        model: model ?? store.settings.defaultModel,
        effort: defaultBrain().effort,
        permissionMode,
      },
      isolated?.worktree,
      helpers,
      as,
    )
  }
  ipcMain.handle('office:recall', (_e, sessionId: unknown) => recall(sessionId))

  // ---------- "Agentes e bots": everyone who already worked here ----------

  ipcMain.handle('office:agentHistory', () =>
    agentHistory({
      ledger: store.ledger,
      agents: manager.list(),
      bots: botStore.bots.filter((b) => !b.demo || process.env.AGENT_OFFICE_DEMO),
      botAgents: (botId) => botStore.agentIds(botId),
      projects: store.settings.projects,
    }),
  )
  ipcMain.handle('office:callBack', async (_e, kind: unknown, raw: unknown): Promise<CalledBack> => {
    if (kind === 'bot') {
      const bot = botStore.bot(cleanThreadId(raw))
      if (!bot) throw new Error('Esse bot não existe mais.')
      const had = !!bot.sessionId
      return { agent: await bots.ensureAgent(bot.id), conversation: had }
    }
    const agentId = id(raw)
    const here = manager.agent(agentId)
    if (here) return { agent: here, conversation: true }
    const was = Object.hasOwn(store.ledger.agents, agentId) ? store.ledger.agents[agentId] : undefined
    if (!was || was.category || was.role) throw new Error('Não achei esse agente no histórico.')
    const as: ReturningAgent = { id: was.id, name: was.name, look: was.look, spentUsd: spentByAgent(store.ledger).get(was.id) }
    const session = lastSession(store.ledger, was.id)
    // The transcript may be gone (Claude Code cleans old ones), or its copy of the repo: then it starts over in its project.
    if (session && (await canRecall(session))) return { agent: await recall(session, as), conversation: true }
    if (!isDir(was.cwd)) throw new Error(`A pasta em que ${was.name} trabalhava não existe mais: ${was.cwd}`)
    return { agent: await manager.summon(was.cwd, { ...defaultBrain(), permissionMode: store.settings.defaultPermissionMode }, undefined, as), conversation: false }
  })

  ipcMain.handle('office:openInTerminal', async (_e, sessionId: unknown) => {
    if (!isSessionId(sessionId)) return { ok: false, message: 'ID de sessão inválido.' }
    const entry = await sessionEntry(sessionId)
    if (!entry?.cwd) return { ok: false, message: 'Não sei em que pasta essa sessão rodava.' }
    return openInTerminal(sessionId, entry.cwd)
  })
}
