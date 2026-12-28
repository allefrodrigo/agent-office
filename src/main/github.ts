import { homedir } from 'node:os'
import { GITHUB_MAX, type GithubItem, type GithubPr, type GithubRepo, type GithubView, type ProjectFloor } from '@shared/types'
import { findOnPath, githubSlug } from './git'
import { git, run, safeGitEnv } from './git/run'

// The GitHub window: open issues and PRs, read with the player's own `gh`. Only reads.

const CACHE_MS = 60_000
type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const str = (v: unknown) => (typeof v === 'string' ? v : '')

function item(raw: unknown): GithubItem | null {
  const r = obj(raw)
  const url = str(r.url)
  if (typeof r.number !== 'number' || !url.startsWith('https://github.com/')) return null
  return {
    number: r.number,
    title: str(r.title),
    url,
    author: str(obj(r.author).login),
    updatedAt: Date.parse(str(r.updatedAt)) || 0,
    labels: (Array.isArray(r.labels) ? r.labels : []).map((l) => str(obj(l).name)).filter(Boolean),
  }
}

/** One word for a PR's checks: any failure wins, then anything still running. */
export function checksOf(rollup: unknown): GithubPr['checks'] {
  if (!Array.isArray(rollup) || !rollup.length) return undefined
  // A check run has status and conclusion; a commit status has only state.
  const states = rollup.map((c) => str(obj(c).conclusion) || str(obj(c).state) || str(obj(c).status))
  if (states.some((s) => /^(FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE)$/.test(s))) return 'fail'
  return states.every((s) => /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(s)) ? 'ok' : 'pending'
}

const REVIEW: Record<string, GithubPr['review']> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'required' }

const list = (out: string): unknown[] => {
  const v: unknown = JSON.parse(out)
  return Array.isArray(v) ? v : []
}
export const parseIssues = (out: string): GithubItem[] => list(out).flatMap((r) => item(r) ?? [])
export const parsePrs = (out: string): GithubPr[] =>
  list(out).flatMap((raw) => {
    const base = item(raw)
    if (!base) return []
    const r = obj(raw)
    const review = REVIEW[str(r.reviewDecision)]
    const checks = checksOf(r.statusCheckRollup)
    return [{ ...base, branch: str(r.headRefName), draft: r.isDraft === true, ...(review ? { review } : {}), ...(checks ? { checks } : {}) }]
  })

/** What gh said, as something the player can act on. */
export function ghError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  if (/gh auth login|not logged in|HTTP 401|authentication/i.test(text)) return 'O GitHub CLI não está conectado. Rode `gh auth login` no terminal.'
  if (/disabled issues/i.test(text)) return 'Este repositório está com as issues desligadas.'
  if (/Could not resolve to a Repository|HTTP 404/i.test(text)) return 'Sua conta do gh não enxerga este repositório.'
  return `O gh não respondeu: ${text.split('\n')[0].slice(0, 200)}`
}

export interface GithubDeps {
  projects(): Pick<ProjectFloor, 'id' | 'cwd'>[]
  /** Folders of the agents in the office. */
  folders(): string[]
}

export class GithubDesk {
  private cache = new Map<string, GithubView>()

  constructor(private d: GithubDeps) {}

  /** Repositories of the floors first, then the ones agents work in. */
  async repos(): Promise<GithubRepo[]> {
    const places: { cwd: string; floor?: string }[] = [...this.d.projects().map((p) => ({ cwd: p.cwd, floor: p.id })), ...[...new Set(this.d.folders())].map((cwd) => ({ cwd }))]
    const slugs = await Promise.all(places.map((p) => slugOf(p.cwd)))
    const repos = new Map<string, GithubRepo>()
    slugs.forEach((slug, i) => {
      if (!slug) return
      const key = slug.toLowerCase()
      const repo = repos.get(key) ?? { slug, floors: [] }
      const floor = places[i].floor
      if (floor) repo.floors.push(floor)
      repos.set(key, repo)
    })
    return [...repos.values()]
  }

  async view(slug: string, fresh = false): Promise<GithubView> {
    // Only a repository of the office: the renderer never names another.
    if (!(await this.repos()).some((r) => r.slug === slug)) throw new Error('Esse repositório não está mais no escritório.')
    const hit = this.cache.get(slug)
    if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit
    const gh = findOnPath(['gh'])
    if (!gh) throw new Error('Não achei o GitHub CLI (gh). Instale com `brew install gh` e rode `gh auth login`.')
    const cwd = homedir()
    const env = await safeGitEnv(cwd)
    const read = (kind: 'issue' | 'pr', fields: string) => run(gh, [kind, 'list', `--repo=github.com/${slug}`, '--state=open', `--limit=${GITHUB_MAX}`, `--json=${fields}`], cwd, { timeout: 30_000 }, env)
    const base = 'number,title,url,author,updatedAt,labels'
    const [issues, prs] = await Promise.allSettled([read('issue', base).then(parseIssues), read('pr', `${base},headRefName,isDraft,reviewDecision,statusCheckRollup`).then(parsePrs)])
    const view: GithubView = {
      slug,
      at: Date.now(),
      issues: issues.status === 'fulfilled' ? issues.value : [],
      prs: prs.status === 'fulfilled' ? prs.value : [],
      ...(issues.status === 'rejected' ? { issuesError: ghError(issues.reason) } : {}),
      ...(prs.status === 'rejected' ? { prsError: ghError(prs.reason) } : {}),
    }
    // A failed read is tried again next time.
    if (issues.status === 'fulfilled' && prs.status === 'fulfilled') this.cache.set(slug, view)
    return view
  }
}

/** The GitHub repository of a folder: its origin, else its first remote. */
async function slugOf(cwd: string): Promise<string | undefined> {
  try {
    const remotes = (await git(cwd, ['remote'], { timeout: 5000 })).split('\n').map((r) => r.trim()).filter((r) => r && !r.startsWith('-'))
    const remote = remotes.includes('origin') ? 'origin' : remotes[0]
    return remote ? githubSlug(await git(cwd, ['remote', 'get-url', remote], { timeout: 5000 })) : undefined
  } catch {
    return undefined // no such folder, or not a repo
  }
}
