import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { AgentSummary, GitBranch } from '../src/shared/types'
import { branchView } from '../src/shared/git-branch'
import { branchOf, createWorktree, githubBranchUrl, guessFrom, parseTrack } from '../src/main/git'
import { BranchWatch } from '../src/main/branches'

// Throwaway repos in the temp folder, never this one.
const made: string[] = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))

function tmp(prefix: string): string {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  made.push(d)
  return d
}

function newRepo(): { dir: string; git: (...args: string[]) => string } {
  const dir = tmp('ao-branch-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'teste@exemplo.com')
  git('config', 'user.name', 'Teste')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'um\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  return { dir, git }
}

const GIT_TIMEOUT = 30_000

describe('ler o branch de um repo', () => {
  it('lê o "ahead/behind" do for-each-ref', () => {
    expect(parseTrack('')).toEqual({})
    expect(parseTrack('ahead 2')).toEqual({ ahead: 2 })
    expect(parseTrack('behind 3')).toEqual({ behind: 3 })
    expect(parseTrack('ahead 1, behind 4')).toEqual({ ahead: 1, behind: 4 })
    expect(parseTrack('gone')).toEqual({ gone: true })
  })

  it('monta o link do branch no GitHub sem levar o token da URL', () => {
    const page = 'https://github.com/acme/app/tree/feat/x'
    expect(githubBranchUrl('https://github.com/acme/app.git', 'feat/x')).toBe(page)
    expect(githubBranchUrl('https://ghp_segredo@github.com/acme/app', 'feat/x')).toBe(page)
    expect(githubBranchUrl('git@github.com:acme/app.git', 'feat/x')).toBe(page)
    expect(githubBranchUrl('ssh://git@github.com/acme/app.git', 'feat/x')).toBe(page)
    expect(githubBranchUrl('https://github.com/acme/app.git', 'feat/a#b')).toBe('https://github.com/acme/app/tree/feat/a%23b')
    expect(githubBranchUrl('https://gitlab.com/acme/app.git', 'main')).toBeUndefined()
    expect(githubBranchUrl('https://github.com.evil.dev/acme/app.git', 'main')).toBeUndefined()
    expect(githubBranchUrl('https://github.com/../app.git', 'main')).toBeUndefined()
    expect(githubBranchUrl('/srv/git/app.git', 'main')).toBeUndefined()
  })

  it('branch local, no GitHub, com commits sem push, HEAD solto e pasta sem git', { timeout: GIT_TIMEOUT }, async () => {
    const { dir, git } = newRepo()
    expect(await branchOf(dir)).toEqual({ branch: 'main' })

    // A remote it can push to, then pointed at GitHub: the tracking branch stays.
    const bare = tmp('ao-branch-remote-')
    execFileSync('git', ['init', '-q', '--bare', bare])
    git('remote', 'add', 'origin', bare)
    git('push', '-q', '-u', 'origin', 'main')
    git('remote', 'set-url', 'origin', 'git@github.com:acme/app.git')
    expect(await branchOf(dir)).toEqual({ branch: 'main', upstream: 'origin/main', url: 'https://github.com/acme/app/tree/main' })

    git('checkout', '-q', '-b', 'feat/novo')
    expect(await branchOf(dir)).toEqual({ branch: 'feat/novo' })
    git('checkout', '-q', 'main')
    writeFileSync(join(dir, 'a.txt'), 'dois\n')
    git('commit', '-qam', 'dois')
    expect((await branchOf(dir))?.ahead).toBe(1)

    git('checkout', '-q', '--detach')
    const detached = (await branchOf(dir))!
    expect(detached.branch).toBe('')
    expect(detached.commit).toMatch(/^[0-9a-f]{7,}$/)

    expect(await branchOf(tmp('ao-sem-git-'))).toBeNull()
  })

  it('a cópia isolada guarda de que branch saiu; nas antigas, adivinha', { timeout: GIT_TIMEOUT }, async () => {
    const { dir, git } = newRepo()
    git('checkout', '-q', '-b', 'feat/chat')
    const wt = (await createWorktree(dir, 'Ada', 'abcd1234'))!
    expect(wt.from).toBe('feat/chat')
    expect(await branchOf(wt.path)).toEqual({ branch: wt.branch })
    // Saved before `from` existed: the branch still at the starting commit.
    expect(await guessFrom({ ...wt, from: undefined })).toBe('feat/chat')
    // The branch moved on: nothing points there, no guess.
    writeFileSync(join(dir, 'a.txt'), 'mudou\n')
    git('commit', '-qam', 'mudou')
    git('branch', '-q', '-f', 'main', 'feat/chat')
    expect(await guessFrom({ ...wt, from: undefined })).toBeUndefined()
  })
})

describe('como o escritório mostra o branch', () => {
  const wt = { path: '/r/.agent-office/worktrees/ada-1', root: '/r/.agent-office/worktrees/ada-1', repo: '/r', branch: 'agent/ada-1', base: 'a'.repeat(40) }

  it('sem git, nada', () => {
    expect(branchView({})).toBeNull()
  })

  it('agente direto na pasta: o branch e se está no GitHub', () => {
    const local = branchView({ git: { branch: 'feat/x' } })!
    expect(local).toMatchObject({ label: 'feat/x', where: 'local', copy: false })
    expect(local.title).toContain('Só neste computador')

    const pushed = branchView({ git: { branch: 'main', upstream: 'origin/main', url: 'https://github.com/a/b/tree/main', ahead: 2, behind: 1 } })!
    expect(pushed).toMatchObject({ label: 'main', where: 'github', sync: '↑2 ↓1' })
    expect(pushed.title).toContain('No GitHub: origin/main')
    expect(pushed.title).toContain('2 commits sem push')
    expect(pushed.title).toContain('1 commit no GitHub que não está aqui')

    expect(branchView({ git: { branch: 'x', upstream: 'gitlab/x' } })!.where).toBe('remote')
    expect(branchView({ git: { branch: 'x', upstream: 'origin/x', url: 'u', gone: true } })!.sync).toBe('apagado no GitHub')
    expect(branchView({ git: { branch: '', commit: 'abc1234' } })!.label).toBe('abc1234')
  })

  it('agente na cópia isolada: "cópia de" o branch de onde saiu', () => {
    const v = branchView({ worktree: { ...wt, from: 'main' }, git: { branch: 'agent/ada-1' } })!
    expect(v).toMatchObject({ label: 'main', prefix: 'cópia de', copy: true, where: 'local' })
    expect(v.title).toContain('feita a partir de main')
    expect(v.title).toContain('Branch da cópia: agent/ada-1')
    // Unknown origin: the copy's own branch, without "cópia de".
    expect(branchView({ worktree: wt })).toMatchObject({ label: 'agent/ada-1', copy: true })
    expect(branchView({ worktree: wt })!.prefix).toBeUndefined()
    // The agent switched to a branch of its own inside the copy: that one shows.
    expect(branchView({ worktree: { ...wt, from: 'main' }, git: { branch: 'feat/y', upstream: 'origin/feat/y', url: 'u' } })).toMatchObject({ label: 'feat/y', copy: false, where: 'github' })
  })
})

describe('BranchWatch', () => {
  it('lê cada pasta uma vez, põe o branch nos agentes e adivinha a origem das cópias antigas', { timeout: GIT_TIMEOUT }, async () => {
    const { dir } = newRepo()
    const wt = (await createWorktree(dir, 'Bia', 'beef0001'))!
    const agents = [
      { id: 'a', cwd: dir },
      { id: 'b', cwd: dir },
      { id: 'c', cwd: dir, worktree: { ...wt, from: undefined } },
      { id: 'd', cwd: tmp('ao-sem-git-') },
    ] as AgentSummary[]
    const got = new Map<string, GitBranch | undefined>()
    const from = new Map<string, string>()
    const watch = new BranchWatch({ list: () => agents, setGit: (id, g) => got.set(id, g), setWorktreeFrom: (id, f) => from.set(id, f) })
    await watch.refresh()
    expect(got.get('a')).toEqual({ branch: 'main' })
    expect(got.get('b')).toEqual({ branch: 'main' })
    expect(got.get('c')).toEqual({ branch: wt.branch })
    expect(got.has('d')).toBe(true)
    expect(got.get('d')).toBeUndefined()
    expect(from.get('c')).toBe('main')
  })
})
