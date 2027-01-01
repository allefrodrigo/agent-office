import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { basename } from 'node:path'
import type { AgentBrain, AgentEdit, AgentStatus, AgentSummary, AttachmentInput, HireRequest, LogEntry, OfficePermissionMode, SquadInfo, SquadProgress, SubagentInfo, WorktreeInfo } from '@shared/types'
import { lookFromSeed } from '@shared/describe'
import { projectFor } from '@shared/projects'
import { buildMessage } from '../attachments'
import { findSquad, readProgress, squadDir, type SquadDefinition } from '../squads'
import { createWorktree } from '../git'
import { endSubagent } from '../subagent-log'
import { runShell, shellContext, shellLogText, shellStatus } from '../shell-mode'
import { cliMode } from '../bots/guard'
import { type Agent, type BotIdentity, type Prompt, type ReturningAgent } from './types'
import { AgentBase } from './base'

/** Office agents: hire, summon, squads, messages, interrupt, fire. */
export abstract class AgentOffice extends AgentBase {
  // ---------- office agents (Claude Agent SDK) ----------

  /**
   * `display` is what the log shows when the prompt itself is long (a ticket brief).
   * In a git repo the agent gets its own worktree unless `req.worktree` is false.
   */
  async hire(req: HireRequest, display?: string): Promise<AgentSummary> {
    const id = randomUUID()
    const name = req.name.trim() || this.freeName()
    const { worktree, note } = await this.isolate(req.cwd, name, id, req.worktree)
    const summary: AgentSummary = {
      id,
      name,
      source: 'office',
      cwd: req.cwd,
      model: req.model || undefined,
      effort: req.effort || undefined,
      accounts: req.accounts?.length ? req.accounts : undefined,
      permissionMode: req.permissionMode,
      status: 'starting',
      activity: 'Chegando ao escritório',
      ...this.seat(req.cwd),
      look: req.look ?? lookFromSeed(req.name + id),
      costUsd: 0,
      createdAt: Date.now(),
      sessionId: randomUUID(),
      ...(worktree ? { worktree } : {}),
    }
    const agent: Agent = { summary, log: [], started: false }
    this.agents.set(id, agent)
    this.upsert(agent)
    this.addLog(agent, 'user', display ?? req.task)
    if (note) this.addLog(agent, 'system', note)
    this.run(agent, req.task)
    return summary
  }

  /**
   * The worktree for a new agent in `cwd`. `wanted` false = none; missing or true = one
   * when `cwd` is in a git repo. A folder without git just works as before; a repo where
   * the worktree can't be made (no commit yet…) also falls back, with a note in the log.
   * Missing on a floor with worktrees turned off = none.
   */
  protected async isolate(cwd: string, name: string, id: string, wanted: boolean | undefined): Promise<{ worktree?: WorktreeInfo; note?: string }> {
    if (wanted === false) return {}
    if (wanted === undefined && projectFor(this.store.settings.projects, cwd)?.worktrees === false) return {}
    try {
      const worktree = await createWorktree(cwd, name, id)
      return worktree ? { worktree, note: `Trabalhando numa cópia isolada (worktree) no branch ${worktree.branch}: ${worktree.root}` } : {}
    } catch (err) {
      return { note: `Não deu para criar a cópia isolada (${err instanceof Error ? err.message : String(err)}). Trabalhando direto na pasta do projeto.` }
    }
  }

  /** An office agent for a saved session; it waits in the lounge until it gets an instruction. */
  recall(
    sessionId: string,
    cwd: string,
    log: LogEntry[],
    defaults: AgentBrain & { permissionMode: OfficePermissionMode },
    worktree?: WorktreeInfo,
    helpers: { info: SubagentInfo; log: LogEntry[] }[] = [],
    as?: BotIdentity | ReturningAgent,
  ): AgentSummary {
    for (const a of this.agents.values()) if (a.summary.sessionId === sessionId) return a.summary
    // started = true: the next message resumes the saved conversation.
    const summary = this.idleAgent(sessionId, cwd, log, true, 'De volta, esperando instruções', defaults, worktree, as?.name, as)
    const agent = this.agents.get(summary.id)
    if (this.store.isAfar(sessionId)) this.ledFromAfar(summary.id)
    if (agent && helpers.length) {
      // The helpers of the saved conversation come back as ended, each with its own log.
      const subs = this.subLogs(agent)
      const done: SubagentInfo[] = []
      for (const x of helpers) {
        subs.seed(x.info.id, x.log)
        for (const dropped of endSubagent(done, x.info)) subs.forget(dropped)
      }
      summary.subagentsDone = done
      this.upsert(agent)
    }
    return summary
  }

  /**
   * A new agent with no task yet, like typing `claude` in a folder: it waits for your first message.
   * `as`: a bot's agent (Chat dos bots), with the bot's name and look.
   */
  async summon(cwd: string, defaults: AgentBrain & { permissionMode: OfficePermissionMode }, wantWorktree?: boolean, as?: BotIdentity | ReturningAgent): Promise<AgentSummary> {
    const sessionId = randomUUID()
    const name = as?.name ?? this.freeName(basename(cwd) || 'Agente')
    const { worktree, note } = await this.isolate(cwd, name, sessionId, wantWorktree)
    const summary = this.idleAgent(sessionId, cwd, [], false, 'Esperando a primeira instrução', defaults, worktree, name, as)
    const agent = this.agents.get(summary.id)
    if (agent && note) this.addLog(agent, 'system', note)
    return summary
  }

  /**
   * "Duplicar": a second agent with the same folder, model, permissions and memory size, waiting for its first
   * message; the original is not touched, so it may be working. `session` is a copy of its conversation
   * (sessions.copySession): that one works in the original's folder, where the copy was saved. Without it the
   * conversation is new, in a worktree of its own when the original has one.
   */
  async duplicate(id: string, session?: string): Promise<AgentSummary> {
    const from = this.agents.get(id)
    if (!from || from.summary.source !== 'office') throw new Error('Esse agente não está mais no escritório.')
    const s = from.summary
    if (s.role === 'orchestrator') throw new Error('Um squad tem um orquestrador só. Duplique um agente comum.')
    const defaults = {
      model: s.model,
      effort: s.effort,
      accounts: s.accounts,
      sessionTokens: s.sessionTokens,
      // As in the resume center: "Sem pedir nada" is picked again on purpose.
      permissionMode: s.permissionMode === 'bypassPermissions' ? ('default' as const) : s.permissionMode,
    }
    const name = this.copyName(s.name)
    const sessionId = session ?? randomUUID()
    const { worktree, note } = session ? { worktree: s.worktree, note: undefined } : await this.isolate(s.cwd, name, sessionId, !!s.worktree)
    const copy = this.idleAgent(sessionId, s.cwd, session ? [...from.log] : [], !!session, 'Esperando a primeira instrução', defaults, worktree, name)
    const agent = this.agents.get(copy.id)!
    if (session && s.afar) this.ledFromAfar(copy.id)
    this.addLog(agent, 'system', session ? `Cópia de ${s.name}, com a conversa até aqui. Trabalha na mesma pasta que ele.` : `Cópia de ${s.name}, com uma conversa nova.`)
    if (note) this.addLog(agent, 'system', note)
    if (s.permissionMode !== defaults.permissionMode) this.addLog(agent, 'system', 'A cópia começa em "Pedir permissão": "Sem pedir nada" não é copiado.')
    return copy
  }

  /** "Ada" → "Ada 2", "Ada 3"…, in the 40 letters a name may have. */
  private copyName(name: string): string {
    const used = new Set([...this.agents.values()].map((a) => a.summary.name))
    const base = name.replace(/ \d+$/, '').slice(0, 36)
    for (let i = 2; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`
  }

  /**
   * An orchestrator for a squad: one Claude Code session that runs the squad's cycle
   * and can only call its own members. It lives on the squad floor.
   */
  runSquad(squad: SquadInfo, task: string, display: string, defaults: AgentBrain & { permissionMode: OfficePermissionMode }): AgentSummary {
    const same = [...this.agents.values()].find((a) => a.summary.role === 'orchestrator' && a.summary.squad === squad.code && a.summary.cwd === squad.cwd)
    if (same) {
      if (this.busy(same)) throw new Error(`${same.summary.name} já está rodando um ciclo. Espere terminar ou interrompa pelo painel.`)
      same.summary.permissionMode = defaults.permissionMode
      // The squad keeps its memory in files: re-reading every past cycle only costs tokens.
      if (this.store.settings.freshSquadCycle) this.freshStart(same.summary.id, 'Ciclo novo, conversa nova: o squad guarda a memória nos arquivos dele.')
      this.sendMessage(same.summary.id, task, display)
      return same.summary
    }
    const id = randomUUID()
    const summary: AgentSummary = {
      id,
      name: squad.name,
      source: 'office',
      cwd: squad.cwd,
      model: defaults.model || undefined,
      effort: defaults.effort || undefined,
      accounts: defaults.accounts?.length ? defaults.accounts : undefined,
      permissionMode: defaults.permissionMode,
      status: 'starting',
      activity: 'Subindo para a Diretoria',
      ...this.seat(squad.cwd, true),
      look: lookFromSeed(`orquestrador:${squad.code}`),
      costUsd: 0,
      createdAt: Date.now(),
      sessionId: randomUUID(),
      role: 'orchestrator',
      squad: squad.code,
    }
    const agent: Agent = { summary, log: [], started: false }
    this.agents.set(id, agent)
    this.watchSquad(agent)
    this.upsert(agent)
    this.addLog(agent, 'user', display)
    this.run(agent, task)
    return summary
  }

  /** Demo mode: an orchestrator with no session behind it; demo.ts plays its cycle. */
  demoOrchestrator(squad: SquadDefinition): AgentSummary {
    const id = randomUUID()
    const summary: AgentSummary = {
      id,
      name: squad.name,
      source: 'office',
      cwd: squad.cwd,
      permissionMode: 'default',
      status: 'working',
      activity: 'Lendo o pipeline',
      ...this.seat(squad.cwd, true),
      look: lookFromSeed(`orquestrador:${squad.code}`),
      costUsd: 0,
      createdAt: Date.now(),
      role: 'orchestrator',
      squad: squad.code,
    }
    const agent: Agent = { summary, log: [], started: true, squad, demo: true }
    this.agents.set(id, agent)
    this.upsert(agent)
    return summary
  }

  /** Demo mode: an office agent with no session behind it; demo.ts plays its runs (routines, bots). */
  demoAgent(name: string, cwd: string, as?: BotIdentity): AgentSummary {
    const id = randomUUID()
    const summary: AgentSummary = {
      id,
      name,
      source: 'office',
      cwd,
      permissionMode: 'default',
      status: 'idle',
      activity: 'Aguardando instruções',
      ...this.seat(cwd),
      look: as?.look ?? lookFromSeed(`demo:${name}`),
      costUsd: 0,
      createdAt: Date.now(),
      ...(as ? { bot: as.bot } : {}),
    }
    const agent: Agent = { summary, log: [], started: true, demo: true }
    this.agents.set(id, agent)
    this.upsert(agent)
    return summary
  }

  /**
   * A routine's or a bot's own agent before its next run: freedom and brain as the routine (or
   * bot) says now. They count from the next start of the CLI (the routine clears the context
   * first); a CLI still open between turns gets the model and the mode right away.
   */
  configure(id: string, patch: { permissionMode?: OfficePermissionMode; model?: string; effort?: AgentBrain['effort']; sessionTokens?: number; name?: string }): void {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office' || this.busy(agent)) return
    const s = agent.summary
    const before = { mode: s.permissionMode, model: s.model, tokens: s.sessionTokens }
    if (patch.permissionMode) s.permissionMode = s.bot && patch.permissionMode === 'bypassPermissions' ? 'default' : patch.permissionMode
    if ('model' in patch) s.model = patch.model || undefined
    if ('effort' in patch) s.effort = patch.effort || undefined
    if (patch.name) this.rename(agent, patch.name)
    if ('sessionTokens' in patch) this.resize(agent, patch.sessionTokens)
    const q = agent.query
    if (q && s.sessionTokens !== before.tokens) q.applyFlagSettings({ autoCompactWindow: s.sessionTokens ?? null }).catch(() => undefined)
    if (q && s.model !== before.model) q.setModel(s.model).catch(() => undefined)
    if (q && s.permissionMode !== before.mode) q.setPermissionMode(s.bot ? cliMode(s.permissionMode) : s.permissionMode).catch(() => undefined)
    this.upsert(agent)
  }

  /**
   * "Editar agente" in the panel: name, model, permissions and session size of an agent already
   * hired, at any time and without losing the conversation. A running CLI takes each change now,
   * and only what it accepted is kept; with no CLI open they count from the next message.
   * A bot's own record is the caller's to change too (BotRunner.configure), or its next run undoes this.
   */
  async edit(id: string, patch: AgentEdit): Promise<AgentSummary> {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office') throw new Error('Esse agente não está mais no escritório.')
    const s = agent.summary
    const mode = patch.permissionMode
    if (mode === 'bypassPermissions' && s.bot) throw new Error('Bots nunca rodam em "Sem pedir nada". Escolha outra permissão.')
    if (mode === 'bypassPermissions' && s.role === 'orchestrator') throw new Error('Orquestradores nunca rodam em "Sem pedir nada". Escolha outra permissão.')
    if (mode === 'bypassPermissions' && mode !== s.permissionMode && agent.query && !agent.canBypass) {
      // The CLI only takes this mode when it starts: close it, and the next message resumes the conversation.
      if (this.busy(agent) || agent.bg?.size) throw new Error(`Para ligar "Sem pedir nada", espere ${s.name} terminar o que está rodando.`)
      this.closeProcess(agent)
    }
    const live = async (change: (q: NonNullable<Agent['query']>) => Promise<unknown>): Promise<void> => {
      const q = agent.query
      if (!q) return
      try {
        await change(q)
      } catch (err) {
        // A CLI that ended meanwhile reads the new value when it starts again.
        if (agent.query === q) throw new Error(`O Claude Code não aceitou a mudança: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
      }
    }
    try {
      if (patch.name) this.rename(agent, patch.name)
      if (mode && mode !== s.permissionMode) {
        await live((q) => q.setPermissionMode(s.bot ? cliMode(mode) : mode))
        s.permissionMode = mode
      }
      if (patch.model !== undefined && (patch.model || undefined) !== s.model) {
        const model = patch.model || undefined
        await live((q) => q.setModel(model))
        s.model = model
      }
      if (patch.sessionTokens !== undefined && (patch.sessionTokens || undefined) !== s.sessionTokens) {
        const tokens = patch.sessionTokens || undefined
        await live((q) => q.applyFlagSettings({ autoCompactWindow: tokens ?? null }))
        this.resize(agent, tokens)
      }
    } finally {
      // Dismissed while the CLI answered: do not bring it back to the window.
      if (this.agents.get(id) === agent) this.upsert(agent)
    }
    return { ...s }
  }

  private rename(agent: Agent, name: string): void {
    if (name === agent.summary.name) return
    agent.summary.name = name
    if (agent.query) agent.renamed = true
  }

  /** The session's new size; the memory gauge follows now when it shrank, else on the next exact reading. */
  private resize(agent: Agent, tokens: number | undefined): void {
    const s = agent.summary
    if (tokens === s.sessionTokens) return
    s.sessionTokens = tokens
    if (s.context && tokens && tokens < s.context.max) this.setContext(agent, s.context.used, tokens)
    this.readContext(agent)
  }

  /** Demo mode: moves a simulated cycle along. */
  demoStep(agentId: string, step: SquadProgress | undefined, status: AgentStatus, activity: string): void {
    const agent = this.agents.get(agentId)
    if (!agent?.demo) return
    agent.summary.squadStep = step
    agent.summary.status = status
    agent.summary.activity = activity
    this.upsert(agent)
  }

  /** Follows squads/<code>/state.json, which the runner rewrites before every step. */
  protected watchSquad(agent: Agent): void {
    const s = agent.summary
    const info = s.squad ? findSquad(s.cwd, s.squad) : undefined
    if (!info) return
    agent.squad = info
    let timer: NodeJS.Timeout | null = null
    const read = () => {
      timer = null
      const step = readProgress(info)
      if (JSON.stringify(step) === JSON.stringify(s.squadStep)) return
      s.squadStep = step
      this.upsert(agent)
    }
    try {
      agent.watcher = watch(squadDir(info), (_e, file) => {
        if (file && file !== 'state.json') return
        if (!timer) timer = setTimeout(read, 250)
      })
      agent.watcher.on('error', () => agent.watcher?.close())
    } catch {
      // folder gone: the step line just stays empty
    }
    read()
  }

  protected idleAgent(
    sessionId: string,
    cwd: string,
    log: LogEntry[],
    started: boolean,
    activity: string,
    defaults: AgentBrain & { permissionMode: OfficePermissionMode },
    worktree?: WorktreeInfo,
    name?: string,
    as?: BotIdentity | ReturningAgent,
  ): AgentSummary {
    const back = as && 'id' in as ? as : undefined
    const id = back?.id ?? randomUUID()
    const summary: AgentSummary = {
      id,
      name: name ?? this.freeName(basename(cwd) || 'Agente'),
      source: 'office',
      cwd,
      model: defaults.model || undefined,
      effort: defaults.effort || undefined,
      accounts: defaults.accounts?.length ? defaults.accounts : undefined,
      ...(defaults.sessionTokens ? { sessionTokens: defaults.sessionTokens } : {}),
      permissionMode: defaults.permissionMode,
      status: 'idle',
      activity,
      ...this.seat(cwd),
      look: as?.look ?? lookFromSeed(sessionId),
      costUsd: 0,
      createdAt: Date.now(),
      sessionId,
      ...(back?.spentUsd ? { spentUsd: back.spentUsd } : {}),
      ...(worktree ? { worktree } : {}),
      ...(as && 'bot' in as ? { bot: as.bot } : {}),
    }
    const agent: Agent = { summary, log, started }
    this.agents.set(id, agent)
    this.upsert(agent)
    return summary
  }

  /** Throws, before anything is sent, when an attachment can't go. */
  sendMessage(id: string, text: string, display?: string, attachments: AttachmentInput[] = []): void {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office' || agent.demo) return
    const built = attachments.length ? buildMessage(text, attachments) : { content: text as Prompt, infos: [] }
    const { infos } = built
    const content = this.withRename(agent, this.withShellNotes(agent, built.content))
    this.addLog(agent, 'user', display ?? text, undefined, undefined, infos.length ? infos : undefined)
    // A new instruction replaces any undelivered result.
    this.dropResults(id)
    if (this.overBudget(agent)) return
    if (agent.input && (agent.query || agent.awaitingSnapshot)) {
      agent.input.push(content)
      this.setStatus(agent, 'working', 'Lendo suas instruções')
    } else {
      this.run(agent, content)
    }
  }

  /**
   * Modo "!": roda o comando do player na pasta do agente, sem o modelo. A saída fica no
   * log e segue junto da próxima mensagem. Não inicia turno nem gasta tokens.
   */
  async runCommand(id: string, command: string): Promise<void> {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office' || agent.demo) return
    if (agent.shell) {
      this.addLog(agent, 'error', 'Já tem um comando seu rodando aqui. Espere terminar ou aperte Esc para interromper.')
      return
    }
    const cwd = agent.summary.worktree?.path ?? agent.summary.cwd
    this.addLog(agent, 'user', `! ${command}`)
    this.addLog(agent, 'tool', command, 'Bash')
    // Parado, o agente aparece trabalhando enquanto o comando roda: assim o Esc interrompe.
    const before = this.busy(agent) ? null : { status: agent.summary.status, activity: agent.summary.activity }
    const activity = 'Rodando seu comando'
    if (before) this.setStatus(agent, 'working', activity)
    const r = await runShell(command, cwd, (child) => (agent.shell = child))
    agent.shell = undefined
    if (this.agents.get(id) !== agent) return // dispensado enquanto rodava
    if (before && agent.summary.status === 'working' && agent.summary.activity === activity) this.setStatus(agent, before.status, before.activity)
    this.addLog(agent, 'tool_result', shellLogText(r), undefined, r.code !== 0)
    if (r.spawnError) return
    ;(agent.shellNotes ??= []).push(shellContext(command, r))
    this.addLog(agent, 'system', `${shellStatus(r)} A saída segue junto da sua próxima mensagem para ${agent.summary.name}.`)
  }

  /** Puts pending "!" outputs in front of a message, once. */
  private withShellNotes(agent: Agent, content: Prompt): Prompt {
    const notes = agent.shellNotes
    if (!notes?.length) return content
    agent.shellNotes = undefined
    const head = `Comandos que eu rodei no terminal (modo "!"), com a saída:\n\n${notes.join('\n\n')}`
    return typeof content === 'string' ? `${head}\n\n${content}` : [{ type: 'text', text: head }, ...content]
  }

  /** Tells a running CLI its new name, once. A slash command must stay first, so it waits for the next message. */
  private withRename(agent: Agent, content: Prompt): Prompt {
    if (!agent.renamed || (typeof content === 'string' && content.startsWith('/'))) return content
    agent.renamed = false
    const head = `(The user renamed you: your name in this office is now ${agent.summary.name}.)`
    return typeof content === 'string' ? `${head}\n\n${content}` : [{ type: 'text', text: head }, ...content]
  }

  /** From now on this conversation has words of a paired computer in it (AgentSummary.afar). */
  ledFromAfar(id: string): void {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.afar) return
    agent.summary.afar = true
    if (agent.summary.sessionId) this.store.markAfar(agent.summary.sessionId)
    this.upsert(agent)
  }

  /** False when it cannot now: the agent is working, or has said nothing yet. */
  compact(id: string): boolean {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office' || !agent.started || this.busy(agent)) return false
    agent.compacting = true
    this.addLog(agent, 'system', 'Compactando: resumindo a conversa para liberar contexto…')
    this.dropResults(id)
    if (agent.input && (agent.query || agent.awaitingSnapshot)) agent.input.push('/compact')
    else this.run(agent, '/compact')
    this.setStatus(agent, 'working', 'Organizando a memória')
    return true
  }

  /** Clears an agent that already talked, so the next message starts a new conversation; `note` says why. */
  freshStart(id: string, note: string): void {
    const agent = this.agents.get(id)
    if (!agent?.started || this.busy(agent)) return
    this.clearContext(id, note)
  }

  /** Same agent, brand-new conversation: closes the session and starts the next one from zero. */
  clearContext(id: string, note = 'Contexto limpo. A próxima mensagem começa uma conversa nova.'): void {
    const agent = this.agents.get(id)
    if (!agent || agent.summary.source !== 'office') return
    this.cancelAgentRequests(id)
    this.dropResults(id)
    agent.input?.close()
    agent.query?.close()
    agent.input = undefined
    agent.query = undefined
    agent.started = false
    agent.compacting = false
    agent.summary.sessionId = randomUUID()
    agent.summary.context = undefined
    agent.summary.afar = undefined
    agent.shellNotes = undefined
    agent.summary.lastTurnAt = undefined
    this.addLog(agent, 'system', note)
    this.setStatus(agent, 'idle', 'Memória limpa, esperando instruções')
    this.upsert(agent)
  }

  /** Agents whose CLI is open with nothing to do: closing it loses nothing running. */
  sleepable(): AgentSummary[] {
    return [...this.agents.values()].filter((a) => this.canSleep(a)).map((a) => a.summary)
  }

  private canSleep(a: Agent): boolean {
    return !!a.query && !a.demo && !this.busy(a) && !a.compacting && !a.shell && !a.bg?.size && !a.summary.subagents?.length
  }

  /** "Liberar RAM": closes an idle agent's CLI. It stays in the office and the next message resumes the conversation. */
  sleep(id: string): boolean {
    const agent = this.agents.get(id)
    if (!agent || !this.canSleep(agent)) return false
    this.closeProcess(agent)
    this.addLog(agent, 'system', 'Dormindo para liberar memória. A próxima mensagem continua a conversa.')
    return true
  }

  isBusy(id: string): boolean {
    const agent = this.agents.get(id)
    return !!agent && this.busy(agent)
  }

  protected busy(agent: Agent): boolean {
    const st = agent.summary.status
    return st === 'working' || st === 'starting' || st === 'waiting'
  }

  async interrupt(id: string): Promise<void> {
    const agent = this.agents.get(id)
    if (agent?.shell) {
      agent.shell.kill('SIGTERM')
      return
    }
    if (!agent?.query) return
    this.cancelAgentRequests(id)
    await agent.query.interrupt().catch(() => undefined)
    this.addLog(agent, 'system', 'Interrompido por você.')
  }

  fire(id: string): void {
    const agent = this.agents.get(id)
    if (!agent) return
    this.cancelAgentRequests(id)
    this.dropResults(id)
    agent.input?.close()
    agent.query?.close()
    agent.watcher?.close()
    agent.subFlush?.cancel()
    agent.shell?.kill('SIGTERM')
    this.agents.delete(id)
    // Its spend stays in the cost book; reports show it as dismissed.
    this.book?.dismissed(id)
    this.send({ type: 'agent:removed', agentId: id })
    this.persist()
  }

  shutdown(): void {
    for (const a of this.agents.values()) {
      a.input?.close()
      a.query?.close()
      a.watcher?.close()
    }
    this.persist()
  }
}
