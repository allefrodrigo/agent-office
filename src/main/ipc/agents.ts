import { ipcMain } from 'electron'
import { isAbsolute } from 'node:path'
import { isDir } from '../squads'
import { cleanLook } from '../templates'
import { repoRoot } from '../git'
import { bangCommand } from '../shell-mode'
import { botsApi } from '../bots/api'
import { copySession } from '../sessions'
import { worktreeFlagSchema, attachmentsSchema, cleanAgentEdit, cleanBrain, cleanHire, messageSchema, parse, pathSchema, permissionDecisionSchema, permissionModeSchema, subagentLogArgsSchema } from '../validate'
import { id, type IpcContext } from './context'

/** Agents: hire, summon, talk to them, answer permissions and ack results. */
export function registerAgentsIpc(ctx: IpcContext): void {
  const { store, manager, board, bots, botStore, broadcast, bridge, updateBadge, defaultBrain } = ctx
  ipcMain.handle('office:getLog', (_e, raw: unknown) => manager.getLog(id(raw)))
  ipcMain.handle('office:getSubagentLog', (_e, ...args: unknown[]) => {
    const [agentId, subId] = parse(subagentLogArgsSchema, args, 'ID inválido.')
    return manager.getSubagentLog(agentId, subId)
  })
  // A permission mode outside the list falls back to the office default.
  ipcMain.handle('office:hire', (_e, req: unknown) =>
    manager.hire({ ...cleanHire(req, store.settings), look: cleanLook((req as { look?: unknown } | null)?.look) }),
  )
  ipcMain.handle('office:summon', (_e, cwd: unknown, mode: unknown, brain: unknown, worktree: unknown) => {
    if (!pathSchema.safeParse(cwd).success || !isDir(cwd)) throw new Error('Escolha uma pasta de projeto que exista.')
    const m = permissionModeSchema.safeParse(mode)
    const permissionMode = m.success ? m.data : store.settings.defaultPermissionMode
    return manager.summon(cwd, { ...defaultBrain(), ...cleanBrain(brain, store.settings.accounts), permissionMode }, worktreeFlagSchema.parse(worktree))
  })
  ipcMain.handle('office:isGitRepo', async (_e, cwd: unknown) => {
    const p = pathSchema.safeParse(cwd)
    return p.success && isAbsolute(p.data) && isDir(p.data) && !!(await repoRoot(p.data))
  })
  ipcMain.handle('office:send', (_e, raw: unknown, text: unknown, attachments: unknown) => {
    const message = parse(messageSchema, text, 'Mensagem grande demais. Mande em partes ou anexe como arquivo.')
    const files = parse(attachmentsSchema.optional(), attachments, 'Anexos inválidos.') ?? []
    // "! comando" sem anexos roda no shell, como no CLI; só vale para o que o player digitou.
    const command = files.length ? null : bangCommand(message)
    if (command) return void manager.runCommand(id(raw), command)
    return manager.sendMessage(id(raw), message, undefined, files)
  })
  ipcMain.handle('office:interrupt', (_e, raw: unknown) => manager.interrupt(id(raw)))
  ipcMain.handle('office:compact', (_e, raw: unknown) => manager.compact(id(raw)))
  ipcMain.handle('office:duplicateAgent', async (_e, raw: unknown, conversation: unknown) => {
    const a = manager.agent(id(raw))
    if (!a) throw new Error('Esse agente não está mais no escritório.')
    // A bot is its job: the copy is a new bot of the Chat (role, settings and memory), already at a desk.
    if (a.bot) {
      const api = botsApi({ store: botStore, runner: bots, settings: () => store.settings, broadcast })
      return bots.ensureAgent(api.duplicateBot(a.bot).id)
    }
    return manager.duplicate(a.id, conversation === true && a.sessionId ? await copySession(a.sessionId, `${a.name} (cópia)`) : undefined)
  })
  ipcMain.handle('office:editAgent', async (_e, raw: unknown, patch: unknown) => {
    const change = cleanAgentEdit(patch)
    const a = await manager.edit(id(raw), change)
    // The bot's record too, so its next runs keep the change.
    if (a.bot && botStore.bot(a.bot)) bots.configure(a.bot, change)
    board.agentRenamed(a.id, a.name)
    return a
  })
  ipcMain.handle('office:clearContext', (_e, raw: unknown) => manager.clearContext(id(raw)))
  ipcMain.handle('office:closeTerminal', (_e, raw: unknown) => bridge.closeSession(id(raw)))

  ipcMain.handle('office:respond', (_e, d: unknown) => manager.respond(parse(permissionDecisionSchema, d, 'Resposta inválida.')))
  ipcMain.handle('office:continueOn', (_e, raw: unknown, account: unknown) => manager.continueOn(id(raw), id(account)))
  ipcMain.handle('office:ackResult', (_e, raw: unknown) => {
    manager.ackResult(id(raw))
    updateBadge()
  })
}
