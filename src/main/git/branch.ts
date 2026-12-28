import type { GitBranch, WorktreeInfo } from '@shared/types'
import { git, SHA_RE } from './run'

/**
 * The branch an agent's folder is on and whether it is on GitHub. Read-only git commands
 * (symbolic-ref, for-each-ref, remote get-url) through the office's safe git.
 */

const READ = { timeout: 5000 }

/** "ahead 2, behind 1", "gone" or "" (in step), from %(upstream:track,nobracket). */
export function parseTrack(track: string): Pick<GitBranch, 'ahead' | 'behind' | 'gone'> {
  const t = track.trim()
  if (t === 'gone') return { gone: true }
  const ahead = Number(/ahead (\d+)/.exec(t)?.[1] ?? 0)
  const behind = Number(/behind (\d+)/.exec(t)?.[1] ?? 0)
  return { ...(ahead ? { ahead } : {}), ...(behind ? { behind } : {}) }
}

/** "owner/repo" of a github.com remote URL (https, ssh or scp-like); a token in the URL never leaves. */
export function githubSlug(remoteUrl: string): string | undefined {
  const m = /^(?:https?:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim())
  return !m || /^\.+$/.test(m[1]) || /^\.+$/.test(m[2]) ? undefined : `${m[1]}/${m[2]}`
}

/**
 * The branch's page on GitHub for a remote URL (https, ssh or scp-like), or undefined when
 * the remote is not github.com. Only owner and repo are taken from the URL, so a token in
 * it never leaves.
 */
export function githubBranchUrl(remoteUrl: string, branch: string): string | undefined {
  const slug = githubSlug(remoteUrl)
  if (!slug || !branch) return undefined
  return `https://github.com/${slug}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`
}

/** Remote URLs barely change: read once a minute per folder. */
const urls = new Map<string, { at: number; url: string }>()
async function remoteUrl(cwd: string, remote: string): Promise<string> {
  const key = `${cwd}\0${remote}`
  const hit = urls.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.url
  // A name starting with '-' would read as an option.
  const url = remote.startsWith('-') ? '' : (await git(cwd, ['remote', 'get-url', remote], READ).catch(() => '')).trim().split('\n')[0]
  urls.set(key, { at: Date.now(), url })
  return url
}

/** Where `cwd` stands in git; null when it is not in a repo (or git is missing). */
export async function branchOf(cwd: string): Promise<GitBranch | null> {
  let branch: string
  try {
    // Exit 1 = detached HEAD.
    branch = (await git(cwd, ['symbolic-ref', '-q', '--short', 'HEAD'], { ...READ, ok: [1] })).trim()
  } catch {
    return null
  }
  if (!branch) {
    const commit = (await git(cwd, ['rev-parse', '--short', 'HEAD'], READ).catch(() => '')).trim()
    return { branch: '', ...(commit ? { commit } : {}) }
  }
  const ref = `refs/heads/${branch}`
  const out = await git(cwd, ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:track,nobracket)', ref], READ).catch(() => '')
  // The pattern also matches refs below it: keep the exact one. None = no commit yet.
  const row = out.split('\n').map((l) => l.split('\0')).find((f) => f[0] === ref)
  const info: GitBranch = { branch }
  const [, full = '', upstream = '', remote = '', track = ''] = row ?? []
  // remote '.' = tracks another local branch: still only on this computer.
  if (!upstream || !remote || remote === '.') return info
  Object.assign(info, { upstream }, parseTrack(track))
  const prefix = `refs/remotes/${remote}/`
  const url = full.startsWith(prefix) ? githubBranchUrl(await remoteUrl(cwd, remote), full.slice(prefix.length)) : undefined
  if (url) info.url = url
  return info
}

/**
 * For copies made before WorktreeInfo.from existed: the branch whose tip is still the
 * copy's starting commit, preferring the one the project folder is on. Undefined when
 * no branch points there any more (it moved on) or only agent copies do.
 */
export async function guessFrom(wt: WorktreeInfo): Promise<string | undefined> {
  if (!SHA_RE.test(wt.base)) return undefined
  const out = await git(wt.repo, ['for-each-ref', `--points-at=${wt.base}`, '--format=%(refname)', 'refs/heads', 'refs/remotes'], READ).catch(() => '')
  const refs = out.split('\n').map((r) => r.trim())
  const local = refs.filter((r) => r.startsWith('refs/heads/')).map((r) => r.slice('refs/heads/'.length))
  const remote = refs.filter((r) => r.startsWith('refs/remotes/') && !r.endsWith('/HEAD')).map((r) => r.split('/').slice(3).join('/'))
  const names = [...local, ...remote].filter((b) => b && !b.startsWith('agent/'))
  const current = (await git(wt.repo, ['symbolic-ref', '-q', '--short', 'HEAD'], { ...READ, ok: [1] }).catch(() => '')).trim()
  return current && names.includes(current) ? current : names[0]
}
