import { helperActivity } from '@shared/describe'
import { branchView } from '@shared/git-branch'
import type { AccountLimit, AgentSummary, AttachmentKind, LogEntry } from '@shared/types'
import { h, icon } from '../dom'

export const BADGE_OPEN_KEY = 'panel-badge-open'

/** Filtros do log: cada entrada tem uma ou mais categorias em data-cat. */
export type LogFilter = 'all' | 'msg' | 'tool' | 'err'
export const FILTERS: { value: LogFilter; label: string; title: string }[] = [
  { value: 'all', label: 'Tudo', title: 'Todo o log' },
  { value: 'msg', label: 'Mensagens', title: 'Só suas mensagens, as respostas e o resultado' },
  { value: 'tool', label: 'Ferramentas', title: 'Só ferramentas, saídas e decisões' },
  { value: 'err', label: 'Erros', title: 'Só erros (e a ferramenta que falhou)' },
]

export const MOD = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+'

export interface PanelActions {
  goTo(id: string): void
  /** The agent's computer, full screen (ui/computer). Missing in the mini mode, which has no room for it. */
  seeScreen?(id: string): void
  closeTerminal(id: string): void
  /** `read`: a result opens straight on the reading screen. */
  openItem(agentId: string, itemId: string, read?: boolean): void
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
  exportConversation(agentId: string): void
  copyReport(agentId: string): void
  /** "Resultado entregue" in the feed, shown again as a card. */
  openResult(agentId: string, entry: LogEntry): void
  /** Esc in the message box: focus the agent's open card. False when there is none. */
  focusCard(): boolean
  /** A plan limit stopped the agent: open the card that offers another account. */
  chooseAccount(agentId: string, limit: AccountLimit): void
}

/** Entradas que o feed mantém no DOM; a busca alcança o log inteiro (AO-36). */
export const FEED_MAX = 400

/** "3 ajudantes" chip ("+3" when compact); hover lists what each subagent is doing. */
export function helpersChip(a: AgentSummary, compact = false): HTMLElement | null {
  const subs = a.subagents ?? []
  if (!subs.length) return null
  const label = subs.length === 1 ? '1 ajudante' : `${subs.length} ajudantes`
  const title = [label, ...subs.map((x) => `${x.type ? `${x.type}: ` : ''}${x.description} · ${helperActivity(x)}`)].join('\n')
  return h('span', { class: 'chip chip-helpers', title }, compact ? `+${subs.length}` : label)
}

export function contextLevel(percent: number): 'ok' | 'warn' | 'full' {
  return percent >= 85 ? 'full' : percent >= 60 ? 'warn' : 'ok'
}

export interface PendingFile {
  id: string
  /** Same key = same file: the path, or type/size/time for pasted data. */
  key: string
  file: File
  name: string
  /** '' when the file has no place on disk (pasted). */
  path: string
  kind: AttachmentKind
}

export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(new Error(`Não consegui ler ${file.name}. Anexe de novo.`))
    r.readAsDataURL(file)
  })
}

/** The agent's own branch when it works in a worktree: "agent/ada-1234abcd" shows as "ada-1234abcd". */
/**
 * The git branch the agent works on: the branch itself, or "cópia de <branch>" while it is
 * on its worktree's own branch. A cloud = the agent's branch is on GitHub (or another
 * remote); none = only on this computer. The tooltip says which, and what is not pushed yet.
 */
export function branchChip(a: AgentSummary): HTMLElement | null {
  const v = branchView(a)
  if (!v) return null
  return h(
    'span',
    { class: `chip chip-branch chip-branch-${v.where}${v.copy ? ' chip-branch-copy' : ''}`, title: v.title },
    icon('branch', 11),
    v.prefix ? h('span', { class: 'chip-branch-pre' }, v.prefix) : null,
    h('span', { class: 'chip-branch-name' }, v.label),
    v.sync ? h('span', { class: 'chip-branch-sync' }, v.sync) : null,
    v.where !== 'local' ? icon('cloud', 11) : null,
  )
}

/** Badge stamp: is the agent's branch on GitHub? A click opens it there. */
export function remoteStamp(a: AgentSummary): HTMLElement | null {
  const g = a.git
  if (!g?.branch) return null
  const sync = branchView(a)?.sync
  if (!g.upstream) return h('span', { class: 'ab-stamp', title: `${g.branch} ainda não foi enviado ao GitHub (sem push): só existe neste computador.` }, icon('laptop', 12), 'só neste computador')
  const text = `${g.url ? 'GitHub' : g.upstream}${sync ? ` ${sync}` : ''}`
  const n = (k: number) => `${k} ${k === 1 ? 'commit' : 'commits'}`
  const title = [g.upstream, g.ahead ? `${n(g.ahead)} sem push` : '', g.behind ? `${n(g.behind)} lá que não ${g.behind === 1 ? 'está' : 'estão'} aqui` : ''].filter(Boolean).join('\n')
  if (!g.url) return h('span', { class: 'ab-stamp', title }, icon('cloud', 12), text)
  const url = g.url
  return h('button', { class: 'ab-stamp', title: `${title}\nAbrir no GitHub`, onclick: () => void window.office.openExternal(url) }, icon('cloud', 12), text)
}

export function shortPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : p
}

/** "claude-opus-5-5[1m]" → "Opus 5.5 · 1M"; aliases like "opus" → "Opus". Anything else stays as is. */
export function modelLabel(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(model)
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1)
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ? ' · 1M' : ''}`
  return /^[a-z]+$/.test(model) ? cap(model) : model
}
