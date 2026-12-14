import type { AgentSummary } from './types'

/** How the office shows the git branch an agent works on (roster, badge). */
export interface BranchView {
  /** Short text: the branch, or the branch the copy came from when the agent is on its own copy. */
  label: string
  /** "cópia de" before `label`, when the agent is on its worktree's own branch and we know where it came from. */
  prefix?: string
  /** On its worktree's own branch (agent/<name>-<id>), which only the office uses. */
  copy: boolean
  /** Where the branch is: on GitHub, on another remote, or only on this computer (never pushed). */
  where: 'github' | 'remote' | 'local'
  /** "↑2 ↓1" (not pushed / not pulled) or "apagado no GitHub"; missing = in step. */
  sync?: string
  /** Tooltip, one fact per line. */
  title: string
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Null when the agent's folder is not a git repo. */
export function branchView(a: Pick<AgentSummary, 'git' | 'worktree'>): BranchView | null {
  const g = a.git
  const wt = a.worktree
  if (!g && !wt) return null
  // Still on the branch the office made for its copy (agent/<name>-<id>), or not read yet.
  const copy = !!wt && (!g || g.branch === wt.branch)
  const where: BranchView['where'] = g?.upstream ? (g.url ? 'github' : 'remote') : 'local'
  const remote = where === 'github' ? 'GitHub' : 'remoto'
  const sync = g?.gone ? `apagado no ${remote}` : [g?.ahead ? `↑${g.ahead}` : '', g?.behind ? `↓${g.behind}` : ''].filter(Boolean).join(' ') || undefined

  const lines: string[] = []
  if (copy) {
    lines.push(wt.from ? `Cópia isolada (worktree) feita a partir de ${wt.from}` : 'Cópia isolada (worktree) do projeto')
    lines.push(`Branch da cópia: ${wt.branch}`)
  } else if (g) {
    lines.push(g.branch ? `Branch: ${g.branch}` : `Sem branch: HEAD solto no commit ${g.commit ?? '?'}`)
    if (wt) lines.push(`Dentro da cópia isolada (worktree) ${wt.branch}`)
  }
  if (g?.upstream) {
    lines.push(`No ${remote}: ${g.upstream}${g.gone ? ' (apagado lá)' : ''}`)
    if (g.ahead) lines.push(`${plural(g.ahead, 'commit', 'commits')} sem push`)
    if (g.behind) lines.push(`${plural(g.behind, 'commit', 'commits')} no ${remote} que não ${g.behind === 1 ? 'está' : 'estão'} aqui`)
  } else if (g?.branch) {
    lines.push('Só neste computador: o branch ainda não foi enviado ao GitHub')
  }
  if (wt) lines.push(wt.root)

  const label = copy ? (wt.from ?? wt.branch) : g!.branch || g!.commit || 'HEAD solto'
  return { label, ...(copy && wt.from ? { prefix: 'cópia de' } : {}), copy, where, ...(sync ? { sync } : {}), title: lines.join('\n') }
}
