import { h, icon } from './dom'

// The floor's buttons at the top (Estúdio, Reunião, Chat, CRM). They sit over whatever is open, so
// the × folds them into a small tab on the window's edge. The keys (E, G, C, V) work either way.

const FOLDED_KEY = 'agent-office:launch-folded'

export interface LaunchBar {
  el: HTMLElement
  /** Something waits behind a button: the folded tab shows a dot. */
  alert(on: boolean): void
}

export function launchBar(...buttons: HTMLElement[]): LaunchBar {
  const dot = h('span', { class: 'launch-dot hidden' })
  const fold = h('button', { class: 'launch-fold', title: 'Recolher estes botões (as teclas continuam valendo)', 'aria-label': 'Recolher os botões do topo', onclick: () => set(true) }, icon('x', 14))
  const open = h('button', { class: 'launch-open', onclick: () => set(false) }, icon('chevron', 13), dot)
  const el = h('div', { class: 'floor-launch' }, ...buttons, fold, open)
  let waiting = false
  const label = () => {
    const text = `Mostrar Reunião e Chat${waiting ? ': tem algo esperando você' : ''}`
    open.title = text
    open.setAttribute('aria-label', text)
  }
  const set = (folded: boolean, focus = true) => {
    el.classList.toggle('folded', folded)
    try {
      localStorage.setItem(FOLDED_KEY, folded ? '1' : '0')
    } catch {
      // only the memory of the choice is lost
    }
    if (focus) (folded ? open : fold).focus()
  }
  label()
  set(localStorage.getItem(FOLDED_KEY) === '1', false)
  return {
    el,
    alert: (on) => {
      waiting = on
      dot.classList.toggle('hidden', !on)
      label()
    },
  }
}
