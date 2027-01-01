import type { OfficeState } from '@shared/types'
import { badgeText } from '@shared/bots-view'
import { h, icon } from '../ui/dom'
import { modal } from '../ui/modals/common'
import { onPhone } from '../ui/phone'
import { boxSheet } from './asks'
import { mobileHook, type OfficeActions } from './hook'
import { mountNotices } from './notices'
import type { PhoneOffice } from './office'
import './mobile.css'
import './cards.css'
import './windows.css'
import './studio.css'

/**
 * What the phone has in place of the dock, the corners and the keys: a bar on top (where you are),
 * the tabs at the bottom and the menu with everything else. The windows are the app's own; on a
 * phone they take the whole screen (mobile.css).
 */

type Tab = 'office' | 'team' | 'inbox'

const LAST_AGENT = 'agent-office:celular-agente'

export function mountShell(a: OfficeActions, phone: PhoneOffice): void {
  const { ui, state } = a
  const badge = () => h('span', { class: 'badge hidden' })
  const setBadge = (el: HTMLElement, n: number) => {
    el.textContent = badgeText(n)
    el.classList.toggle('hidden', !n)
  }

  // ---------- top ----------
  const floorNum = h('span', { class: 'mb-floor-num' })
  const floorName = h('span', { class: 'mb-floor-name' })
  const floorBtn = h('button', { class: 'mb-floor', type: 'button', 'aria-haspopup': 'dialog', onclick: () => panelSheet('floors', 'Elevador') }, floorNum, floorName, icon('chevron', 14))
  const stat = h('button', { class: 'mb-stat', type: 'button', onclick: () => show('team') })
  const usage = h('button', { class: 'mb-usage', type: 'button', title: 'Limites e uso do computador', 'aria-label': 'Limites e uso do computador', onclick: () => panelSheet('info', 'Limites e computador') }, icon('gauge', 18))
  const offline = h('div', { class: 'mb-offline hidden', role: 'status' }, 'Sem conexão com o computador. Tentando de novo…')
  const top = h('header', { class: 'mb-top' }, floorBtn, stat, usage)

  // ---------- tabs ----------
  const inboxBadge = badge()
  const menuBadge = badge()
  const tabs: Record<Tab, HTMLButtonElement> = {
    office: h('button', { type: 'button', onclick: () => show('office') }, icon('home', 22), 'Escritório'),
    team: h('button', { type: 'button', onclick: () => show('team') }, icon('users', 22), 'Agentes'),
    inbox: h('button', { type: 'button', onclick: () => show('inbox') }, icon('inbox', 22), 'Caixa', inboxBadge),
  }
  const add = h('button', { type: 'button', class: 'mb-new', 'aria-label': 'Novo agente', onclick: () => (show('office'), a.newAgent()) }, icon('plus', 26))
  const more = h('button', { type: 'button', 'aria-haspopup': 'dialog', onclick: () => menu() }, icon('grid', 22), 'Mais', menuBadge)
  const bar = h('nav', { class: 'mb-bar', 'aria-label': 'Escritório' }, tabs.office, tabs.team, add, tabs.inbox, more)
  ui.append(top, offline, bar)

  let tab: Tab = 'office'
  const inboxEl = ui.querySelector<HTMLElement>('.inbox')!
  function show(next: Tab): void {
    tab = next
    document.body.dataset.tab = next
    // over a list, the card would hide what was asked for
    if (next !== 'office') a.closeItem()
    const open = !inboxEl.classList.contains('hidden')
    if (open !== (next === 'inbox')) a.inbox()
    for (const [id, b] of Object.entries(tabs)) {
      if (id === next) b.setAttribute('aria-current', 'page')
      else b.removeAttribute('aria-current')
    }
  }
  // An item picked in the inbox closes it: the tab goes back to the office, under the card.
  new MutationObserver(() => tab === 'inbox' && inboxEl.classList.contains('hidden') && show('office')).observe(inboxEl, { attributes: true, attributeFilter: ['class'] })
  // "Ver no mapa" in the list of agents.
  ui.querySelector('.roster')?.addEventListener('click', (e) => (e.target as HTMLElement).closest('.icon-btn:not(.roster-compact-btn)') && show('office'), true)
  show('office')
  mobileHook.away = () => tab !== 'office'
  if (onPhone()) a.overview()

  // ---------- the HUD's own cards, each in a sheet ----------

  /** Shows the elevator or the limits card, which the HUD keeps drawing, over the map. */
  function panelSheet(name: 'floors' | 'info', title: string): void {
    const card = ui.querySelector<HTMLElement>(`.${name}`)
    if (!card) return
    if (name === 'info' && !card.classList.contains('info-open')) card.querySelector<HTMLElement>('.info-strip')?.click()
    const close = () => {
      document.body.classList.remove(`show-${name}`)
      scrim.remove()
    }
    const scrim = h('div', { class: 'mb-scrim', onclick: close }, h('div', { class: 'mb-sheet-head' }, h('span', {}, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar' }, icon('x', 20))))
    card.before(scrim)
    document.body.classList.add(`show-${name}`)
    if (name === 'floors') {
      const gone = (e: Event) => {
        if (!(e.target as HTMLElement).closest('.floor-btn, .floors-group')) return
        card.removeEventListener('click', gone)
        close()
      }
      card.addEventListener('click', gone)
    }
  }

  // ---------- menu ----------
  const notices = mountNotices(phone, a)

  function menu(): void {
    const n = a.counts()
    const close = () => el.remove()
    const item = (name: string, label: string, run: () => void, count = 0) =>
      h('button', { class: 'mb-item', type: 'button', onclick: () => (close(), run()) }, h('span', { class: 'mb-item-icon' }, icon(name, 22), count ? h('span', { class: 'badge' }, badgeText(count)) : null), h('span', {}, label))
    const studio = a.studio()
    const crm = a.crm()
    const group = (title: string, ...items: (HTMLElement | null)[]) => h('section', { class: 'mb-group' }, h('h2', {}, title), h('div', { class: 'mb-grid' }, ...items))
    const el = modal(
      'Mais',
      [
        group(
          'Trabalho',
          item('message', 'Chat', () => a.chat(), n.chat),
          item('kanban', 'Quadro', a.board, n.review),
          item('mic', 'Reunião', a.meeting),
          item('clock', 'Rotinas', a.routines),
          studio ? item('spark', 'Estúdio', studio) : null,
          crm ? item('users', 'CRM', crm, n.crm) : null,
          item('branch', 'GitHub', a.github),
          item('history', 'Retomar', a.resume),
          item('report', 'Relatórios', a.reports),
        ),
        group(
          'Escritório',
          item('rack', 'Bastidores', a.backstage),
          item('coffee', 'Café', a.coffee),
          item('moon', 'Luzes', () => void a.night()),
          item('radio', 'Rádio', a.radio),
          item('user', 'Minha sala', a.goHome),
          item('power', 'Dispensar', a.skull),
          item('gear', 'Ajustes', () => a.settings()),
          item('help', 'Sobre', a.about),
        ),
        h('section', { class: 'mb-group' }, h('h2', {}, 'Este celular'), notices.row(), h('button', { class: 'btn', type: 'button', onclick: () => void leave() }, 'Desconectar este celular')),
      ],
      [],
      close,
    )
    el.classList.add('mb-menu')
    ui.append(el)
  }

  async function leave(): Promise<void> {
    const r = await boxSheet({ message: 'Desconectar este celular?', detail: 'Para entrar de novo, você vai precisar de um QR code gerado no computador.', buttons: ['Desconectar', 'Cancelar'], danger: true })
    if (r.response !== 0) return
    await notices.off().catch(() => undefined)
    await fetch('/leave', { method: 'POST' }).catch(() => undefined)
    location.replace('/')
  }

  // ---------- what changes ----------
  const draw = () => {
    const n = a.counts()
    setBadge(inboxBadge, n.inbox)
    setBadge(menuBadge, n.chat + n.review + n.crm)
    tabs.inbox.classList.toggle('pulse', n.inbox > 0)
    let working = 0
    let all = 0
    for (const x of state.everyone()) {
      all++
      if (x.status === 'working' || x.status === 'starting') working++
    }
    stat.textContent = !all ? 'Nenhum agente' : working ? `${working} trabalhando` : all === 1 ? '1 agente livre' : `${all} agentes livres`
    const on = ui.querySelector<HTMLElement>('.floors .floor-btn.on')
    floorNum.textContent = on?.querySelector('.floor-num')?.textContent ?? 'T'
    floorName.textContent = on?.querySelector('.floor-name')?.textContent ?? 'Térreo'
    floorBtn.setAttribute('aria-label', `Andar: ${floorName.textContent}. Abrir o elevador`)
  }
  a.onCounts(draw)
  a.onFloor(draw)
  requestAnimationFrame(draw)

  phone.onSay((text, kind) => a.toast(text, kind))

  // ---------- back gesture ----------
  // Android's back closes what is open, the last one first, instead of leaving the office.
  history.pushState(1, '')
  window.addEventListener('popstate', () => {
    history.pushState(1, '')
    const open = [...document.querySelectorAll<HTMLElement>('#mobile-asks > .backdrop, #ui .backdrop, #ui .dialog-wrap:not(.hidden), #ui > .panel:not(.hidden), .mb-scrim')].filter((x) => x.getClientRects().length)
    const last = open.at(-1)
    if (!last) return show('office')
    if (last.matches('.mb-scrim')) return last.click()
    const back = [...last.querySelectorAll<HTMLElement>('.phone-back')].find((x) => x.getClientRects().length)
    if (back) return back.click()
    const close = last.querySelector<HTMLElement>('[title^="Fechar"], [aria-label^="Fechar"], [title^="Voltar"]')
    if (close) close.click()
    else last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })

  // ---------- keyboard ----------
  // A phone's keyboard has no Shift+Enter: Enter breaks the line, and the button sends.
  window.addEventListener('keydown', (e) => e.key === 'Enter' && !e.metaKey && !e.ctrlKey && e.target instanceof HTMLTextAreaElement && onPhone() && e.stopPropagation(), true)

  // ---------- the line ----------
  let late = 0
  phone.onState((s) => {
    clearTimeout(late)
    // A blink of the signal is not news.
    if (s === 'offline') late = window.setTimeout(() => offline.classList.remove('hidden'), 1_500)
    else offline.classList.add('hidden')
    if (s === 'lost') void startOver()
  })

  /** Text not sent yet: loading the page again would lose it. */
  const typed = () => [...ui.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type=text], input:not([type])')].some((x) => x.value.trim() && x.getClientRects().length)

  /** Away for too long: the page loads again, but not over something typed. */
  async function startOver(): Promise<void> {
    const again = () => {
      const id = a.showing()
      if (id) sessionStorage.setItem(LAST_AGENT, id)
      location.reload()
    }
    if (!typed()) return again()
    await phone.refresh(snapshot()).catch(() => undefined)
    const timer = setInterval(() => {
      if (typed()) return
      clearInterval(timer)
      again()
    }, 2_000)
  }

  const snapshot = (): OfficeState => ({
    agents: [...state.agents.values()],
    permissions: [...state.permissions.values()],
    results: [...state.results.values()],
    tickets: [...state.tickets.values()],
    bridge: state.bridge,
    settings: state.settings,
    platform: state.platform,
    usage: state.usage,
    accounts: state.accounts,
    system: state.system,
    squads: state.squads,
    ledgerToday: state.ledgerToday,
    dataNotices: [],
    onBattery: state.onBattery,
    backstage: state.backstage,
    routines: state.routines,
    macJobs: state.macJobs,
    caffeineAwake: state.caffeineAwake,
    remote: state.remote,
    mobile: state.mobile,
    offices: Object.fromEntries(state.remote.peers.filter((p) => state.paired.peer(p.id)).map((p) => [p.id, {} as OfficeState['offices'][string]])),
    visitors: {},
  })

  const last = sessionStorage.getItem(LAST_AGENT)
  sessionStorage.removeItem(LAST_AGENT)
  if (last && state.agents.has(last)) a.openAgent(last)
}
