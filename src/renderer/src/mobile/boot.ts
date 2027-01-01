import { markTourDone } from '../ui/tour-plan'
import { mobileHook } from './hook'
import { phoneOffice } from './office'
import { mountShell } from './shell'

// The phone's page: the line to the computer first, then the same office as the window (../main).

const wait = document.getElementById('mobile-wait')!
const phone = phoneOffice()
window.office = phone.office

/** A phone, or a tablet standing: narrower than the app's window ever gets. A tablet lying down keeps the computer's layout. */
const small = matchMedia('(max-width: 899px), (max-height: 520px)')
const layout = () => document.body.classList.toggle('phone', small.matches)
small.addEventListener('change', layout)
layout()

// The iPhone's keyboard covers the page: what is left of it goes to mobile.css (--vh, --vt).
const view = window.visualViewport
const keyboard = () => {
  if (!view) return
  const up = view.scale < 1.05 && innerHeight - view.height > 120
  document.body.classList.toggle('kb', up)
  document.body.style.setProperty('--vh', up ? `${view.height}px` : '100dvh')
  document.body.style.setProperty('--vt', up ? `${view.offsetTop}px` : '0px')
}
view?.addEventListener('resize', keyboard)
view?.addEventListener('scroll', keyboard)

let started = false
phone.onState((s) => {
  if (s === 'online' && !started) {
    started = true
    mobileHook.mount = (actions) => {
      mountShell(actions, phone)
      wait.remove()
    }
    void import('../main')
  } else if (!started && s === 'offline') {
    wait.querySelector('p')!.textContent = 'O computador ainda não respondeu. Confira se ele está acordado, com o Agent Office aberto, e se o Tailscale está conectado aqui. Continuo tentando.'
  }
})
// The tour points at keys and corners the phone does not have.
markTourDone(localStorage)
phone.line.open()
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined)
