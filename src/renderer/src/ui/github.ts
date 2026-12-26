import './tools.css'
import { GITHUB_MAX, type GithubItem, type GithubPr, type GithubRepo, type GithubView, type ProjectFloor } from '@shared/types'
import { h, icon, timeAgo } from './dom'
import { cleanError, modal } from './modals'
import type { Toast } from './backstage/shared'

const REPO_KEY = 'agent-office:github-repo'
const TAB_KEY = 'agent-office:github-tab'
const REVIEW = { approved: ['aprovado', 'ok'], changes: ['pede mudanças', 'err'], required: ['espera revisão', 'warn'] } as const
const CHECKS = { ok: ['checks ok', 'ok'], fail: ['checks falharam', 'err'], pending: ['checks rodando', 'warn'] } as const

const tag = ([text, tone]: readonly [string, string]) => h('span', { class: `tl-tag ${tone}`.trim() }, text)

function itemRow(it: GithubItem | GithubPr, toast: Toast): HTMLElement {
  const pr = 'branch' in it ? it : undefined
  return h(
    'button',
    { class: 'tl-row', title: 'Abrir no GitHub', onclick: () => void window.office.openExternal(it.url).catch((err) => toast(cleanError(err), 'err')) },
    h('span', { class: 'tl-num' }, `#${it.number}`),
    h('span', { class: 'tl-main' }, h('span', { class: 'tl-title' }, it.title), h('span', { class: 'tl-sub' }, [it.author, it.updatedAt ? `atualizado ${timeAgo(it.updatedAt)}` : '', pr?.branch].filter(Boolean).join(' · '))),
    h('span', { class: 'tl-tags' }, pr?.draft ? tag(['rascunho', '']) : null, pr?.review ? tag(REVIEW[pr.review]) : null, pr?.checks ? tag(CHECKS[pr.checks]) : null, ...it.labels.slice(0, 3).map((l) => tag([l, '']))),
  )
}

/** Open issues and PRs of the office's repositories (H). It starts on the floor's repository. */
export function openGithub(root: HTMLElement, opts: { toast: Toast; project: ProjectFloor | null | undefined }): void {
  if (root.querySelector('.backdrop-github')) return
  let repos: GithubRepo[] = []
  let view: GithubView | null = null
  let error = ''
  let loading = true
  let tab: 'issues' | 'prs' = localStorage.getItem(TAB_KEY) === 'prs' ? 'prs' : 'issues'
  const select = h('select', { class: 'input', 'aria-label': 'Repositório' })
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Filtrar por título, número, autor ou label', 'aria-label': 'Filtrar' })
  const refresh = h('button', { class: 'icon-btn', title: 'Atualizar', 'aria-label': 'Atualizar', onclick: () => void load(true) }, icon('history', 16))
  const tabs = h('div', { class: 'bs-tabs', role: 'tablist' })
  const body = h('div', { class: 'tl-rows' })

  const draw = () => {
    const tabBtn = (key: typeof tab, label: string, n: number | undefined) =>
      h(
        'button',
        {
          class: `bs-tab${tab === key ? ' on' : ''}`,
          role: 'tab',
          'aria-selected': String(tab === key),
          onclick: () => {
            tab = key
            localStorage.setItem(TAB_KEY, key)
            draw()
          },
        },
        label,
        n === undefined ? null : h('span', { class: 'bs-count' }, n >= GITHUB_MAX ? `${n}+` : String(n)),
      )
    tabs.replaceChildren(tabBtn('issues', 'Issues abertas', view && !view.issuesError ? view.issues.length : undefined), tabBtn('prs', 'PRs abertos', view && !view.prsError ? view.prs.length : undefined))
    refresh.disabled = loading || !repos.length
    const note = (text: string, err = false) => body.replaceChildren(h('p', { class: `tl-note${err ? ' err' : ''}` }, text))
    if (error) return note(error, true)
    if (loading && !view) return note('Lendo do GitHub…')
    if (!repos.length) return note('Nenhum repositório do GitHub por aqui. Crie um andar com a pasta de um projeto que tenha remoto no github.com.')
    if (!view) return
    const failed = tab === 'issues' ? view.issuesError : view.prsError
    if (failed) return note(failed, true)
    const all: (GithubItem | GithubPr)[] = tab === 'issues' ? view.issues : view.prs
    const q = search.value.trim().toLowerCase()
    const hits = all.filter((i) => !q || [`#${i.number}`, i.title, i.author, ...i.labels].some((t) => t.toLowerCase().includes(q)))
    if (!hits.length) return note(q ? 'Nada com esse filtro.' : tab === 'issues' ? 'Nenhuma issue aberta.' : 'Nenhum PR aberto.')
    body.replaceChildren(...hits.map((i) => itemRow(i, opts.toast)), ...(all.length >= GITHUB_MAX ? [h('p', { class: 'tl-note' }, `Mostrando os ${GITHUB_MAX} mais recentes. O resto está no GitHub.`)] : []))
  }
  let turn = 0
  const load = async (fresh = false) => {
    const mine = ++turn
    const slug = select.value
    if (view?.slug !== slug) view = null
    loading = true
    error = ''
    draw()
    try {
      const v = await window.office.githubView(slug, fresh)
      if (mine !== turn) return
      view = v
    } catch (err) {
      if (mine !== turn) return
      error = cleanError(err)
    }
    loading = false
    draw()
  }
  select.addEventListener('change', () => {
    localStorage.setItem(REPO_KEY, select.value)
    void load()
  })
  search.addEventListener('input', draw)

  const close = () => {
    turn++
    el.remove()
  }
  const el = modal('GitHub', [h('div', { class: 'tl-bar' }, select, refresh), tabs, search, body], [h('button', { class: 'btn btn-primary', onclick: close }, 'Fechar')], close)
  el.classList.add('backdrop-github')
  root.append(el)
  draw()
  void window.office.githubRepos().then(
    (list) => {
      if (!el.isConnected) return
      repos = list
      select.replaceChildren(...list.map((r) => h('option', { value: r.slug }, r.slug)))
      select.disabled = !list.length
      const saved = localStorage.getItem(REPO_KEY)
      const start = list.find((r) => opts.project && r.floors.includes(opts.project.id)) ?? list.find((r) => r.slug === saved) ?? list[0]
      if (start) {
        select.value = start.slug
        return load()
      }
      loading = false
      draw()
    },
    (err: unknown) => {
      loading = false
      error = cleanError(err)
      draw()
    },
  )
}
