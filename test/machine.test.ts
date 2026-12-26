import { describe, expect, it } from 'vitest'
import { githubSlug } from '../src/main/git'
import { checksOf, ghError, parseIssues, parsePrs } from '../src/main/github'
import { biggest, busiest, idleSessions, openApps, workingSessions } from '../src/main/machine'
import type { PsRow } from '../src/main/backstage/procs'

const row = (pid: number, ppid: number, mb: number, args: string, cpu = 0): PsRow => ({ pid, ppid, startedAt: 0, cpu, rss: mb * 1024, args })
const MB = 1024 * 1024
const sid = '11111111-2222-3333-4444-555555555555'

describe('Liberar RAM', () => {
  it('soma o CLI do agente parado com o que roda abaixo dele', () => {
    const rows = [row(10, 1, 300, `/Users/x/.local/bin/claude --resume=${sid}`), row(11, 10, 50, 'node mcp.js'), row(12, 11, 5, 'sh'), row(20, 1, 900, '/Users/x/.local/bin/claude')]
    expect(idleSessions([{ id: 'a', name: 'Ada', sessionId: sid }, { id: 'b', name: 'Bob', sessionId: 'x' }], rows)).toEqual([{ agentId: 'a', name: 'Ada', mem: 355 * MB }, { agentId: 'b', name: 'Bob' }])
  })

  it('soma a CPU do que cada agente roda, em % da máquina, o mais pesado primeiro', () => {
    const rows = [row(10, 1, 1, `claude --resume=${sid}`, 5), row(11, 10, 1, 'node vitest', 180), row(20, 1, 1, 'claude', 90)]
    expect(workingSessions([{ id: 'b', name: 'Bob' }, { id: 'a', name: 'Ada', sessionId: sid }], rows, 10)).toEqual([{ agentId: 'a', name: 'Ada', cpu: 18.5 }, { agentId: 'b', name: 'Bob' }])
  })

  it('junta os ajudantes no app, sem o próprio escritório, sem apps do sistema e sem os pequenos', () => {
    const rows = [
      row(1, 0, 200, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 20),
      row(2, 1, 300, '/Applications/Google Chrome.app/Contents/Frameworks/Helper (Renderer).app/Contents/MacOS/Helper (Renderer) --x', 45),
      row(3, 0, 800, '/Applications/Agent Office.app/Contents/MacOS/Agent Office'),
      row(4, 0, 900, '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder'),
      row(5, 0, 20, '/Applications/Mini.app/Contents/MacOS/Mini', 80),
      row(6, 0, 700, '/Users/x/Applications/Meu.app/Contents/MacOS/Meu'),
      row(7, 0, 700, 'node /Applications/Falso.app/x'),
    ]
    const apps = openApps(rows, '/Users/x', '/Applications/Agent Office.app/Contents/MacOS/Agent Office', 10)
    const chrome = { path: '/Applications/Google Chrome.app', name: 'Google Chrome', mem: 500 * MB, cpu: 6.5 }
    expect(biggest(apps)).toEqual([{ path: '/Users/x/Applications/Meu.app', name: 'Meu', mem: 700 * MB, cpu: 0 }, chrome])
    // Para a CPU conta quem usa, mesmo pequeno.
    expect(busiest(apps)).toEqual([{ path: '/Applications/Mini.app', name: 'Mini', mem: 20 * MB, cpu: 8 }, chrome])
  })
})

describe('GitHub', () => {
  it('lê dono e repositório do remoto, sem o token', () => {
    expect(githubSlug('https://token@github.com/ana/site.git\n')).toBe('ana/site')
    expect(githubSlug('git@github.com:ana/site.git')).toBe('ana/site')
    expect(githubSlug('https://gitlab.com/ana/site.git')).toBeUndefined()
    expect(githubSlug('https://github.com/../site')).toBeUndefined()
  })

  it('lê issues e PRs, e descarta o que não aponta para o GitHub', () => {
    const base = { number: 7, title: 'Bug', url: 'https://github.com/ana/site/issues/7', author: { login: 'ana' }, updatedAt: '2026-12-01T00:00:00Z', labels: [{ name: 'bug' }] }
    const read = { number: 7, title: 'Bug', url: base.url, author: 'ana', updatedAt: Date.UTC(2026, 11, 1), labels: ['bug'] }
    expect(parseIssues(JSON.stringify([base, { ...base, url: 'javascript:alert(1)' }, null]))).toEqual([read])
    expect(parsePrs(JSON.stringify([{ ...base, headRefName: 'fix', isDraft: true, reviewDecision: 'APPROVED', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] }]))).toEqual([{ ...read, branch: 'fix', draft: true, review: 'approved', checks: 'ok' }])
    expect(parsePrs(JSON.stringify([{ ...base, headRefName: 'fix', isDraft: false, reviewDecision: '', statusCheckRollup: [] }]))).toEqual([{ ...read, branch: 'fix', draft: false }])
  })

  it('resume os checks: falha vence, depois o que ainda roda', () => {
    expect(checksOf([{ conclusion: 'FAILURE' }, { status: 'IN_PROGRESS', conclusion: '' }])).toBe('fail')
    expect(checksOf([{ conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }])).toBe('pending')
    expect(checksOf([{ state: 'SUCCESS' }, { conclusion: 'SKIPPED' }])).toBe('ok')
    expect(checksOf([])).toBeUndefined()
  })

  it('diz o que fazer quando o gh falha', () => {
    expect(ghError(new Error('To get started with GitHub CLI, please run:  gh auth login'))).toContain('gh auth login')
    expect(ghError(new Error("the 'ana/site' repository has disabled issues"))).toContain('desligadas')
  })
})
