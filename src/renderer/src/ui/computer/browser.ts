import { hostOf, isLocalUrl, linksOf, type VisitedLink } from '@shared/computer'
import type { ComputerItem } from '@shared/types'
import { h, icon } from '../dom'
import { renderMarkdown } from '../markdown'
import { clockOf, type Desk, type DeskApp } from './desk'
import { emptyState, toolButton, type Win, type Windows } from './windows'

type View = { kind: 'search'; id: string } | { kind: 'link'; url: string }

/**
 * The agent's browser: what it searched, the pages it read (the text it got from them) and every
 * address of the session. Nothing loads from the web here: a page opens for real only in your own
 * browser, by the button.
 */
export class BrowserApp implements DeskApp {
  readonly win: Win
  private side = h('nav', { class: 'pc-side pc-hist', 'aria-label': 'Páginas e buscas da sessão' })
  private address = h('div', { class: 'pc-address' })
  private page = h('div', { class: 'pc-scroll pc-page', tabindex: 0 })
  private out: HTMLButtonElement
  private view: View | null = null

  constructor(
    private desk: Desk,
    windows: Windows,
  ) {
    this.win = windows.add('browser', 'Navegador', { x: 0.12, y: 0.06, w: 0.66, h: 0.76 })
    this.out = h('button', { type: 'button', class: 'btn btn-small', onclick: () => this.view?.kind === 'link' && void window.office.openExternal(this.view.url) }, icon('external', 13), 'Abrir no meu navegador')
    this.win.body.append(
      this.side,
      h(
        'div',
        { class: 'pc-main' },
        h('div', { class: 'pc-bar' }, this.address, toolButton('copy', 'Copiar o endereço', () => this.view?.kind === 'link' && this.desk.copy(this.view.url, 'Endereço copiado.')), this.out),
        this.page,
      ),
    )
    this.draw()
  }

  reset(): void {
    this.view = null
    this.draw()
  }

  update(items: ComputerItem[]): void {
    if (items.some((i) => i.kind === 'page' || i.kind === 'search' || i.kind === 'say' || i.kind === 'command')) this.draw()
  }

  show(item: ComputerItem, live: boolean): HTMLElement | null {
    if (item.kind !== 'page' && item.kind !== 'search') return null
    if (live) {
      this.view = item.kind === 'search' ? { kind: 'search', id: item.id } : { kind: 'link', url: item.url }
      this.draw()
    }
    return this.address
  }

  open(url: string): void {
    this.view = { kind: 'link', url }
    this.win.open()
    this.draw()
    this.page.scrollTop = 0
  }

  private draw(): void {
    const items = this.desk.feed.list()
    const links = linksOf(items)
    const searches = items.filter((i) => i.kind === 'search').reverse()
    const pages = links.filter((l) => l.from !== 'search')
    if (!this.view) {
      if (pages[0]) this.view = { kind: 'link', url: pages[0].url }
      else if (searches[0]) this.view = { kind: 'search', id: searches[0].id }
    }
    const v = this.view
    const row = (on: boolean, name: string, title: string, sub: string, onclick: () => void) =>
      h('button', { type: 'button', class: 'pc-side-row' + (on ? ' on' : ''), title, 'aria-current': on ? 'true' : undefined, onclick }, icon(name, 13), h('span', { class: 'pc-side-text' }, h('span', {}, sub || title)))
    const group = (title: string, rows: HTMLElement[]) => (rows.length ? [h('h3', {}, title), ...rows] : [])
    const linkRow = (l: VisitedLink) =>
      row(v?.kind === 'link' && v.url === l.url, isLocalUrl(l.url) ? 'cpu' : 'globe', l.url, l.title || l.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), () => this.open(l.url))
    const top = this.side.scrollTop
    this.side.replaceChildren(
      ...group('Rodando no computador', pages.filter((l) => isLocalUrl(l.url)).slice(0, 8).map(linkRow)),
      ...group('Páginas lidas', pages.filter((l) => l.from === 'page' && !isLocalUrl(l.url)).slice(0, 60).map(linkRow)),
      ...group('Buscas', searches.slice(0, 40).map((s) => row(v?.kind === 'search' && v.id === s.id, 'search', s.query, s.query, () => ((this.view = { kind: 'search', id: s.id }), this.draw())))),
      ...group('Links citados', pages.filter((l) => l.from === 'text' && !isLocalUrl(l.url)).slice(0, 60).map(linkRow)),
    )
    this.side.hidden = !this.side.childElementCount
    this.side.scrollTop = top
    this.drawPage(items, links)
  }

  private drawPage(items: ComputerItem[], links: VisitedLink[]): void {
    const v = this.view
    this.out.hidden = v?.kind !== 'link'
    if (!v) {
      this.address.textContent = 'Nenhuma página aberta'
      this.page.replaceChildren(emptyState('Nada aberto ainda', 'As páginas que o agente ler, as buscas e os links citados na sessão ficam aqui.'))
      return
    }
    if (v.kind === 'search') {
      const s = items.find((i) => i.id === v.id)
      if (s?.kind !== 'search') return
      this.address.replaceChildren(icon('search', 13), h('span', {}, s.query))
      this.page.replaceChildren(
        s.links.length
          ? h('ol', { class: 'pc-results' }, s.links.map((l) => h('li', {}, h('button', { type: 'button', onclick: () => this.open(l.url) }, h('strong', {}, l.title || l.url), h('small', {}, hostOf(l.url))))))
          : s.done
            ? emptyState('Sem resultados', s.text.slice(0, 300))
            : h('div', { class: 'pc-loading' }, 'Buscando…'),
      )
      return
    }
    this.address.replaceChildren(icon(isLocalUrl(v.url) ? 'cpu' : 'globe', 13), h('span', { title: v.url }, v.url))
    const visit = items.filter((i) => i.kind === 'page' && i.url === v.url).at(-1)
    if (visit?.kind === 'page' && !visit.done) this.page.replaceChildren(h('div', { class: 'pc-loading' }, 'Carregando a página…'))
    else if (visit?.kind === 'page' && visit.text.trim()) {
      this.page.replaceChildren(h('p', { class: 'pc-page-note' }, `${visit.isError ? 'A página não abriu para o agente' : 'O que o agente leu nesta página'}, às ${clockOf(visit.t)}.`), h('article', { class: 'pc-read' }, renderMarkdown(visit.text)))
    } else {
      const known = links.find((l) => l.url === v.url)
      this.page.replaceChildren(
        h(
          'div',
          { class: 'pc-empty' },
          h('strong', {}, known?.title || hostOf(v.url)),
          h('p', {}, isLocalUrl(v.url) ? 'Um site que o agente rodou neste computador. Se ainda estiver no ar, abre no seu navegador.' : 'O agente citou este endereço, mas não leu a página por aqui.'),
        ),
      )
    }
  }
}
