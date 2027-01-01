import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import type { AgentSummary, ChangedFile, LogEntry, ResultChanges, Settings } from '@shared/types'
import { GROUND_FLOOR_ID } from '@shared/meeting-map'
import { projectFor } from '@shared/projects'
import { askOf, FAR_ERROR, farEntry, isClosed, isHomeAsk } from '@shared/remote'
import { allows, FAR_LEVEL, FAR_LIMITS, type FarArgs, type FarCall, type FarFiles, type FarMethod, type FarReply } from '@shared/remote-calls'
import type { AgentManager } from '../agents'
import { commitChanges, fileDiff, removeWorktree } from '../git'
import { bangCommand } from '../shell-mode'
import { cleanBrain } from '../validate'
import type { PeerRecord } from './store'

/**
 * What a paired computer may have done here. The other side is one of the player's own machines, but a
 * taken one must not get more than its level: every order is checked again, against this office as it is now.
 *
 * WARNING (remote execution): at the "command" level the other computer runs code here, as this user.
 * That is what it is for. So the level starts at "view", is only raised on this computer's screen
 * (ipc/remote.ts), and never reaches a shell, a folder outside the floors, "Sem pedir nada" or
 * "Sempre permitir".
 */

/** Hires a paired computer may ask for in a minute: an agent spends money by itself. */
const HIRES = { n: 3, ms: 60_000 }

/** A folder as the disk spells it: links followed and, on Windows, its real case. */
const real = (path: string): string => {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** An "@" that could start a mention: not in an e-mail, a quoted import or a link. The wide forms count too. */
const MENTION = /(?<![\p{L}\p{N}_.%+\-'"`/])[@\uFF20\uFE6B](?=(\S{1,300}))/gu
/** A plain path from the agent's own folder, with a line number or punctuation after it: "src/a.ts:12", "Ana:". */
const OWN_PATH = /^((?:\.?[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/)*\.?[\p{L}\p{N}_-][\p{L}\p{N}_.-]*)\/?(?:#L\d+(?:-\d+)?|(?::\d+){1,2}(?:-\d+)?)?[.,;:!?)\]]*$/u

/**
 * WARNING: Claude Code opens what follows an "@" by itself, without asking: "@~/.ssh/id_rsa" in a message
 * would hand a file outside the floors to whoever may only talk. Its rules for what is a mention change
 * and are not ours to guess, so only a plain path of the agent's folder keeps its "@". Any other gets a
 * space, which makes it plain text: the agent still reads it, and has to ask before opening the file.
 */
export function plainMentions(text: string, folder: string): string {
  const top = real(folder)
  const inside = (path: string) => {
    const at = real(join(top, path))
    return at === top || at.startsWith(top + sep)
  }
  return text.replace(MENTION, (at, rest: string) => {
    const path = rest.length < 300 ? OWN_PATH.exec(rest)?.[1] : undefined
    // The CLI drops the punctuation at the end, so what it would open is checked too.
    return path && inside(path) && inside(path.replace(/\W+$/, '')) ? '@' : `${at} `
  })
}

/** Says no in the player's words; anything else that breaks says only that it failed. */
export class Refusal extends Error {}

export interface CommandDeps {
  manager: Pick<
    AgentManager,
    'agent' | 'list' | 'result' | 'pendingRequests' | 'getLog' | 'sendMessage' | 'interrupt' | 'compact' | 'clearContext' | 'ackResult' | 'respond' | 'hire' | 'summon' | 'fire' | 'setChanges' | 'ledFromAfar'
  >
  settings(): Pick<Settings, 'projects' | 'accounts'>
  /** The count on the Dock or the taskbar follows a result received from afar. */
  acked(): void
  /** A line for whoever is at this computer: what the other one just did. */
  did(peer: string, text: string): void
  now?(): number
}

type Peer = PeerRecord & { id: string }
type Handlers = { [M in FarMethod]: (args: FarArgs[M], peer: Peer) => Promise<FarReply[M]> | FarReply[M] }

export class RemoteCommands {
  private hires = new Map<string, number[]>()

  constructor(private d: CommandDeps) {}

  /** Runs an order of a paired computer, or throws a Refusal with the reason. */
  async run(peer: Peer, call: FarCall): Promise<unknown> {
    if (!allows(peer.level, FAR_LEVEL[call.method])) throw new Refusal(peer.level === 'talk' ? 'Daqui você só conversa. Para isso, libere "Comandar" no outro computador.' : 'Daqui você só vê. Libere mais no outro computador, em Configurações → Computadores.')
    return (this.handlers[call.method] as (args: unknown, peer: Peer) => unknown)(call.args, peer)
  }

  /** The log of an agent, for a computer that may talk to it; null when it may not. */
  log(peer: Peer, agentId: string): LogEntry[] | null {
    const a = this.visible(peer, agentId)
    // A bot's conversation is in the Chat, which does not cross.
    if (!allows(peer.level, 'talk') || !a || a.bot) return null
    return this.d.manager.getLog(agentId).slice(-FAR_LIMITS.log).map(farEntry)
  }

  private visible(peer: Peer, agentId: string): AgentSummary | undefined {
    const a = this.d.manager.agent(agentId)
    return a && peer.floors.includes(a.project ?? GROUND_FLOOR_ID) ? a : undefined
  }

  /** An agent this computer may give orders to. One on a hidden floor does not exist for it. */
  private agent(peer: Peer, agentId: string): AgentSummary {
    const a = this.visible(peer, agentId)
    if (!a) throw new Refusal('Esse agente não está mais no escritório.')
    if (a.bot) throw new Refusal('Esse agente é um bot do Chat: fale com ele no computador dele.')
    if (isClosed(a)) throw new Refusal('Esse agente roda sem pedir nada, então só aceita ordens no computador dele.')
    return a
  }

  private officeAgent(peer: Peer, agentId: string): AgentSummary {
    const a = this.agent(peer, agentId)
    if (a.source !== 'office') throw new Refusal('É uma sessão do terminal: responda no terminal do outro computador.')
    return a
  }

  private result(peer: Peer, resultId: string) {
    const r = this.d.manager.result(resultId)
    if (!r || !this.visible(peer, r.agentId)) throw new Refusal('Esse resultado já foi recebido.')
    this.agent(peer, r.agentId)
    return r
  }

  /** A result's files, whether they may all be seen, and the ones that may. */
  private changes(peer: Peer, resultId: string) {
    const r = this.result(peer, resultId)
    if (!r.changes) throw new Refusal('Ainda não sei o que esse agente mudou.')
    return { r, c: r.changes, seen: this.seen(peer, r.agentId, r.changes) }
  }

  /** The files on floors this computer sees: the repository may be bigger than the floor the agent works on. */
  private seen(peer: Peer, agentId: string, c: ResultChanges): ChangedFile[] {
    const floors = this.d.settings().projects.map((p) => ({ ...p, cwd: real(p.cwd) }))
    const wt = this.d.manager.agent(agentId)?.worktree
    const root = real(c.root)
    // An isolated copy stands for the project's own folder.
    const top = wt && real(wt.root) === root ? real(wt.repo) : root
    // Without git, a file outside the root comes with its whole path: that one stays home.
    return c.files.filter((f) => !isAbsolute(f.path) && peer.floors.includes(projectFor(floors, join(top, f.path))?.id ?? GROUND_FLOOR_ID))
  }

  /**
   * Text for an agent, and nothing but text. "!" runs in the shell for whoever sits here. "/" runs a
   * command of Claude Code, and some change its settings or open other folders (/config, /mcp, /add-dir).
   */
  private words(text: string, folder: string): string {
    const first = text.replace(/^[\s\p{Cf}\p{Default_Ignorable_Code_Point}]+/u, '')
    if (bangCommand(text) || first.startsWith('!')) throw new Refusal('Comando com "!" só roda no computador dele. Peça ao agente com palavras.')
    if (first.startsWith('/')) throw new Refusal('Comando com "/" só roda no computador dele. Para compactar ou limpar, use os botões; para usar uma skill, peça com palavras.')
    return plainMentions(text, folder)
  }

  private did(peer: Peer, text: string): void {
    this.d.did(peer.id, `${peer.name} ${text}`)
  }

  private readonly handlers: Handlers = {
    send: ({ agentId, text, files }, peer) => {
      const a = this.officeAgent(peer, agentId)
      if (!text.trim() && !files?.length) throw new Refusal('Escreva uma mensagem.')
      const words = this.words(text, a.worktree?.path ?? a.cwd)
      this.d.manager.ledFromAfar(agentId)
      this.d.manager.sendMessage(agentId, words, undefined, files?.map(({ name, mime, dataBase64 }) => ({ name, mime, dataBase64 })))
      this.did(peer, `mandou uma mensagem para ${a.name}.`)
      return null
    },
    interrupt: async ({ agentId }, peer) => {
      const a = this.officeAgent(peer, agentId)
      await this.d.manager.interrupt(agentId)
      this.did(peer, `interrompeu ${a.name}.`)
      return null
    },
    compact: ({ agentId }, peer) => {
      const a = this.officeAgent(peer, agentId)
      if (!this.d.manager.compact(agentId)) throw new Refusal(`${a.name} está trabalhando ou ainda não conversou. Compacte quando ele estiver livre.`)
      return null
    },
    clear: ({ agentId }, peer) => {
      const a = this.officeAgent(peer, agentId)
      this.d.manager.clearContext(agentId)
      this.did(peer, `limpou a conversa de ${a.name}.`)
      return null
    },
    ack: ({ resultId }, peer) => {
      this.result(peer, resultId)
      this.d.manager.ackResult(resultId)
      this.d.acked()
      return null
    },
    result: ({ resultId }, peer) => {
      const r = this.result(peer, resultId)
      const c = r.changes
      const changes: FarFiles | undefined = c && {
        git: c.git,
        files: this.seen(peer, r.agentId, c).slice(0, FAR_LIMITS.changed).map(({ path, status, added, removed, binary }) => ({ path, status, ...(added === undefined ? {} : { added }), ...(removed === undefined ? {} : { removed }), ...(binary ? { binary } : {}) })),
        total: c.total ?? c.files.length,
        ...(c.branch ? { branch: c.branch } : {}),
        ...(c.committed ? { committed: c.committed } : {}),
        ...(c.discarded ? { discarded: true } : {}),
      }
      // Why it stopped may name an account or a folder: that stays here, as in viewOffice.
      if (r.isError) return { text: FAR_ERROR, isError: true, ...(changes ? { changes } : {}) }
      return { text: r.text.length > FAR_LIMITS.text ? `${r.text.slice(0, FAR_LIMITS.text - 60)}\n\n… (o resto está no outro computador)` : r.text, isError: r.isError, ...(changes ? { changes } : {}) }
    },
    diff: async ({ resultId, path }, peer) => {
      const { c, seen } = this.changes(peer, resultId)
      if (!seen.some((f) => f.path === path)) throw new Refusal('Esse arquivo não é de um andar que você vê, ou não mudou nesse resultado.')
      const text = await fileDiff(c, path)
      return { text: text.length > FAR_LIMITS.text ? `${text.slice(0, FAR_LIMITS.text - 60)}\n… (o resto está no outro computador)` : text }
    },
    commit: async ({ resultId, message }, peer) => {
      const { r, c, seen } = this.changes(peer, resultId)
      if (!c.git || c.committed || c.discarded) throw new Refusal('Não há mudanças para commitar aqui.')
      if (seen.length < c.files.length) throw new Refusal('Esse resultado mexeu em arquivos fora dos andares que você vê. Confira e faça o commit no computador dele.')
      const sha = await commitChanges(c, message)
      this.d.manager.setChanges(r.id, { ...c, committed: sha })
      this.did(peer, `commitou o trabalho de ${this.d.manager.agent(r.agentId)?.name ?? 'um agente'} (${sha}).`)
      return { sha }
    },
    respond: (d, peer) => {
      const p = this.d.manager.pendingRequests().find((x) => x.id === d.requestId)
      const a = p && this.visible(peer, p.agentId)
      if (!p || !a) throw new Refusal('Esse pedido já foi respondido.')
      this.agent(peer, p.agentId)
      if (isHomeAsk(p)) throw new Refusal('Isso muda os bots daquele computador: responda lá.')
      // What was not read whole is not allowed: the page says so, and this is where it holds.
      if (d.behavior === 'allow' && askOf(p).cut) throw new Refusal('Esse pedido não coube inteiro na sua tela. Leia e responda no computador dele, ou negue.')
      if (d.behavior === 'allow' && p.kind === 'question' && !Object.keys(d.answers ?? {}).length) throw new Refusal('Responda à pergunta.')
      // The words of the answer steer the agent as a message does.
      this.d.manager.ledFromAfar(p.agentId)
      this.d.manager.respond({ requestId: d.requestId, behavior: d.behavior, message: d.message, answers: p.kind === 'question' ? d.answers : undefined }, peer.name)
      this.did(peer, p.kind === 'question' ? `respondeu a ${a.name}.` : `${d.behavior === 'allow' ? 'permitiu' : 'negou'} um pedido de ${a.name}.`)
      return null
    },
    hire: async (q, peer) => {
      const floor = this.d.settings().projects.find((p) => p.id === q.floor)
      if (q.floor === GROUND_FLOOR_ID && peer.floors.includes(GROUND_FLOOR_ID)) throw new Refusal('O térreo não tem uma pasta. Escolha um andar com projeto.')
      if (!floor || !peer.floors.includes(floor.id)) throw new Refusal('Esse andar não existe mais lá.')
      const task = this.words(q.task, floor.cwd)
      this.countHire(peer.id)
      // The model is checked here too; the accounts are always the floor's own.
      const { model, effort } = cleanBrain({ model: q.model, effort: q.effort }, this.d.settings().accounts)
      const name = q.name.trim().slice(0, FAR_LIMITS.name)
      const a = task.trim()
        ? await this.d.manager.hire({ name, cwd: floor.cwd, task, model, effort, permissionMode: q.permissionMode })
        : await this.d.manager.summon(floor.cwd, { model, effort, permissionMode: q.permissionMode }, undefined, name ? { id: randomUUID(), name } : undefined)
      this.d.manager.ledFromAfar(a.id)
      this.did(peer, `contratou ${a.name} no andar ${floor.name}.`)
      return { agentId: a.id, name: a.name }
    },
    fire: async ({ agentId }, peer) => {
      const a = this.officeAgent(peer, agentId)
      const wt = a.worktree
      const shared = !!wt && this.d.manager.list().some((x) => x.id !== a.id && x.worktree?.root === wt.root)
      this.d.manager.fire(agentId)
      this.did(peer, `dispensou ${a.name}.`)
      if (!wt || shared) return {}
      // Never forced: with anything to lose, the copy stays for someone to look at over there.
      const note = await removeWorktree(wt, false).catch(() => `A cópia isolada ficou no outro computador (branch ${wt.branch}).`)
      return note ? { note: note.slice(0, 1_000) } : {}
    },
  }

  private countHire(peer: string): void {
    const now = this.d.now?.() ?? Date.now()
    const recent = (this.hires.get(peer) ?? []).filter((t) => now - t < HIRES.ms)
    if (recent.length >= HIRES.n) throw new Refusal('Já chamei três agentes neste minuto. Espere um pouco e tente de novo.')
    this.hires.set(peer, [...recent, now])
  }
}
