import { arrowList, rove } from '../a11y'
import { h, icon } from '../dom'
import { phoneBack } from '../phone'

// The frame of Configurações: the list of subjects on the left, one of them open on the right.

export type SettingsTab = 'you' | 'agents' | 'economy' | 'accounts' | 'floors' | 'meetings' | 'chat' | 'crm' | 'mobile' | 'computers' | 'video' | 'data' | 'help'

export interface TabSpec {
  id: SettingsTab
  label: string
  icon: string
  /** Starts a new group: a line above it. */
  group?: boolean
  /** Built the first time it opens. What is typed stays while the window is open. */
  build(): HTMLElement[]
  /** Another tab opened. */
  leave?(): void
  /** Something here waits for the player: a dot on the tab, with this text. */
  alert?(): string | undefined
}

const TAB_KEY = 'agent-office:settings-tab'

/** `open` empty = the tab of the last time. */
export function settingsTabs(tabs: TabSpec[], open?: SettingsTab): { el: HTMLElement; show(id: SettingsTab): void; alerts(): void; focus(): void } {
  const nav = h('div', { class: 'set-nav', role: 'tablist', 'aria-label': 'Assuntos', 'aria-orientation': 'vertical' })
  const panels = h('div', { class: 'set-panels' })
  const where = h('span', {})
  const el = h('div', { class: 'set-frame' }, nav, h('div', { class: 'set-side' }, h('div', { class: 'set-back' }, phoneBack('Voltar aos assuntos', () => front(false)), where), panels))
  const front = (on: boolean) => el.classList.toggle('at-main', on)
  const parts = tabs.map((spec) => {
    const dot = h('span', { class: 'set-dot hidden' })
    const btn = h(
      'button',
      { class: 'set-tab', type: 'button', role: 'tab', id: `set-tab-${spec.id}`, 'aria-controls': `set-panel-${spec.id}`, onclick: () => (show(spec.id), front(true)) },
      icon(spec.icon, 16),
      h('span', {}, spec.label),
      dot,
    )
    const panel = h('div', { class: 'set-panel hidden', role: 'tabpanel', id: `set-panel-${spec.id}`, 'aria-labelledby': `set-tab-${spec.id}` })
    if (spec.group) nav.append(h('div', { class: 'set-line', role: 'presentation' }))
    nav.append(btn)
    panels.append(panel)
    return { spec, btn, panel, dot }
  })
  const buttons = parts.map((p) => p.btn)
  let current: SettingsTab | null = null

  function show(id: SettingsTab): void {
    if (id === current) return
    const before = parts.find((p) => p.spec.id === current)
    current = id
    localStorage.setItem(TAB_KEY, id)
    parts.forEach((p, i) => {
      const on = p.spec.id === id
      if (on && !p.panel.childElementCount) p.panel.append(...p.spec.build())
      p.btn.classList.toggle('on', on)
      p.btn.setAttribute('aria-selected', String(on))
      p.panel.classList.toggle('hidden', !on)
      if (on) rove(buttons, i)
      if (on) where.textContent = p.spec.label
    })
    panels.scrollTop = 0
    before?.spec.leave?.()
  }

  // ↑ and ↓ walk the list and open as they go.
  arrowList(nav, '.set-tab')
  nav.addEventListener('focusin', (e) => {
    const part = parts.find((p) => p.btn === e.target)
    if (part) show(part.spec.id)
  })

  const alerts = () => {
    for (const { spec, dot } of parts) {
      const text = spec.alert?.()
      dot.classList.toggle('hidden', !text)
      dot.title = text ?? ''
      dot.replaceChildren(...(text ? [h('span', { class: 'sr-only' }, ` (${text})`)] : []))
    }
  }

  const last = localStorage.getItem(TAB_KEY)
  show(open ?? tabs.find((t) => t.id === last)?.id ?? tabs[0].id)
  alerts()
  front(!!open)
  return { el, show: (id) => (show(id), front(true)), alerts, focus: () => parts.find((p) => p.spec.id === current)?.btn.focus() }
}
