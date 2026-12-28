import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { BOT_GROUND_FLOOR, SENSITIVE_KINDS, SENSITIVE_LABEL, type Bot, type BotPermissionMode, type SensitiveKind } from '@shared/types'

// Chat dos bots: what an office agent may change in a bot by itself (bots/mcp-admin.ts), and what
// waits for the player's yes. A bot runs alone, on a timer, on the player's account: an agent
// that read something hostile must not be able to hand a bot more power, or a new job for a bot
// that already runs without asking, without the player seeing it. Pure, tested in bots-admin.test.ts.

/** The part of a bot that decides what it can do. */
export type BotPower = Pick<Bot, 'role' | 'permissionMode' | 'askBefore' | 'apps' | 'worktree' | 'floor' | 'cwd' | 'accounts' | 'dailyBudgetUsd'>

export const MODE_LABEL: Record<BotPermissionMode, string> = {
  plan: 'Planejar',
  default: 'Pedir permissão',
  acceptEdits: 'Aceitar edições',
  auto: 'Automático',
}

const MODE_RANK: Record<BotPermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2, auto: 3 }

/** A bot that asks for everything: "Pedir permissão" or "Planejar", every sensitive kind held. */
export function guarded(b: Pick<Bot, 'permissionMode' | 'askBefore'>): boolean {
  return MODE_RANK[b.permissionMode] <= MODE_RANK.default && SENSITIVE_KINDS.every((k) => b.askBefore.includes(k))
}

/** The real path (symlinks resolved), or null when it cannot be read. */
export function realPath(p: string): string | null {
  try {
    return realpathSync.native(resolve(p))
  } catch {
    return null
  }
}

/**
 * `child` is `folder` or inside it, by real paths: a symlink inside a floor that points out of
 * it counts as outside. Fails closed: a path that cannot be resolved is never inside.
 */
export function within(child: string, folder: string): boolean {
  const c = realPath(child)
  const f = realPath(folder)
  if (!c || !f) return false
  return c === f || c.startsWith(f.endsWith(sep) ? f : f + sep)
}

/**
 * Characters that show nothing or flip the text's direction, where a text could hide from the player what
 * the bot will read. The joiner and the variation selector stay only inside an emoji.
 */
const HIDDEN =
  /(?:(?!(?<=[\p{Extended_Pictographic}#*\d])\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800])+/gu

/** A name, a folder or any short text of the approval card: one line, what does not show becomes "\uFFFD". */
export const cardLine = (s: string): string => s.replace(/\s+/g, ' ').replace(HIDDEN, '\uFFFD').trim()

/** From this many letters on, the card says how long the text is: there is more below the fold. */
const LONG_TEXT = 300

/**
 * A role or a task for the approval card, whole: what the yes lets run must be readable there. Blank
 * lines go and the other lines are indented, so a text cannot push its end out of sight nor pass for
 * another line of the card.
 */
export function cardText(text: string): string {
  const lines = text
    .split(/[\r\n\u2028\u2029]+/)
    .map(cardLine)
    .filter(Boolean)
  const size = text.trim().length
  return `${size > LONG_TEXT ? `[leia até o fim: ${size.toLocaleString('pt-BR')} letras] ` : ''}${lines.join('\n    ')}`
}

const usd = (n: number) => (n > 0 ? `US$ ${n.toFixed(2).replace('.', ',')}` : 'sem teto')
const kinds = (list: SensitiveKind[]) => list.map((k) => SENSITIVE_LABEL[k]).join(', ')

/**
 * Why a change from `before` to `after` needs the player's yes, one line per reason (empty: the
 * agent may do it alone). More power: a mode that asks less, a sensitive kind no longer held,
 * more connections, no worktree, a folder outside the office's floors, other accounts, a higher
 * daily cap. A new job (role) for a bot that does not ask for everything also waits, and is shown whole.
 * `safeFolders`: the floors' folders and the agent's own, where a bot may work without a yes.
 */
export function powerChanges(before: BotPower, after: BotPower, safeFolders: readonly string[]): string[] {
  const out: string[] = []
  if (MODE_RANK[after.permissionMode] > MODE_RANK[before.permissionMode]) {
    out.push(`Modo de permissão: ${MODE_LABEL[before.permissionMode]} → ${MODE_LABEL[after.permissionMode]}`)
  }
  const dropped = before.askBefore.filter((k) => !after.askBefore.includes(k))
  if (dropped.length) out.push(`Deixa de pedir antes de: ${kinds(dropped)}`)
  if (before.apps !== 'all') {
    const was = before.apps
    if (after.apps === 'all') out.push('Conexões: passa a ver todos os servidores MCP')
    else {
      const added = after.apps.filter((a) => !was.includes(a))
      if (added.length) out.push(`Conexões novas: ${added.map(cardLine).join(', ')}`)
    }
  }
  if (before.worktree && !after.worktree) out.push('Deixa de trabalhar numa worktree própria e passa a mexer na pasta do projeto')
  const moved = after.floor !== before.floor || (after.floor === BOT_GROUND_FLOOR && after.cwd !== before.cwd)
  if (moved && after.floor === BOT_GROUND_FLOOR && after.cwd && !safeFolders.some((f) => within(after.cwd as string, f))) {
    out.push(`Trabalha numa pasta fora dos andares: ${cardLine(after.cwd)}`)
  }
  if (JSON.stringify(after.accounts ?? null) !== JSON.stringify(before.accounts ?? null)) {
    out.push(`Contas do Claude: ${after.accounts?.length ? after.accounts.join(', ') : 'as do andar'}`)
  }
  if (before.dailyBudgetUsd > 0 && (after.dailyBudgetUsd === 0 || after.dailyBudgetUsd > before.dailyBudgetUsd)) {
    out.push(`Teto de gasto por dia: ${usd(before.dailyBudgetUsd)} → ${usd(after.dailyBudgetUsd)}`)
  }
  if (after.role !== before.role && !guarded(after)) {
    out.push(`Função nova para um bot em "${MODE_LABEL[after.permissionMode]}"${after.askBefore.length < SENSITIVE_KINDS.length ? ' que não pede antes de tudo' : ''}: ${cardText(after.role)}`)
  }
  return out
}

/** A task for an automation: on a bot that does not ask for everything, it waits for a yes. */
export function taskNeedsYes(bot: Pick<Bot, 'permissionMode' | 'askBefore'>, prompt: string, before?: string): boolean {
  return !guarded(bot) && !!prompt.trim() && prompt.trim() !== (before ?? '').trim()
}

/**
 * Saving an automation of `bot` (agenda or evento) with this task, on or off: a yes when the
 * task is new or changed (taskNeedsYes), or when a paused one with a task of its own starts
 * running again. Turning it back on is the same as bot_automation_update's resume, which asks.
 */
export function automationNeedsYes(
  bot: Pick<Bot, 'permissionMode' | 'askBefore'>,
  prompt: string,
  enabled: boolean,
  old?: { prompt: string; enabled: boolean },
): boolean {
  return taskNeedsYes(bot, prompt, old?.prompt) || (!guarded(bot) && !!prompt.trim() && enabled && !!old && !old.enabled)
}
