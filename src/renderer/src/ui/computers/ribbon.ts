import type { FloorView } from '@shared/remote'
import type { RemoteLevel } from '@shared/types'
import type { State } from '../../state'
import { h, icon } from '../dom'
import { cleanError } from '../modals'
import { watchersLine } from './text'

// Two strips at the top: where you are, on a paired computer's floor (in its color), and who is
// looking at this office, with the button that stops it.

/** What you may do on the floor you stand on. */
const THERE: Record<RemoteLevel, string> = {
  off: 'A conexão caiu: isto é o que estava na tela.',
  view: 'Só vendo.',
  talk: 'Você pode conversar com os agentes.',
  command: 'Você comanda daqui: N chama um agente.',
}

export interface RemoteRibbon {
  /** The floor on screen; null = one of this computer. */
  floor(far: FloorView | null): void
}

export function mountRemoteRibbon(root: HTMLElement, state: State, actions: { goHome(): void; toast(text: string, kind?: 'info' | 'ok' | 'err'): void }): RemoteRibbon {
  const where = h('span', { class: 'remote-where' })
  const there = h('div', { class: 'remote-strip remote-there card hidden', role: 'status' }, icon('laptop', 15), where, h('button', { class: 'btn btn-small', type: 'button', onclick: () => actions.goHome() }, 'Voltar ao meu escritório'))
  const who = h('span', {})
  const pause = () => {
    window.office
      .remotePause(true)
      .then(() => actions.toast('Acesso pausado: ninguém vê este escritório. Volte a liberar em Configurações → Computadores.', 'ok'))
      .catch((err) => actions.toast(cleanError(err), 'err'))
  }
  const seen = h('div', { class: 'remote-strip remote-seen card hidden', role: 'status' }, icon('eye', 15), who, h('button', { class: 'btn btn-small', type: 'button', onclick: pause }, 'Pausar'))
  root.append(h('div', { class: 'remote-bar' }, there, seen))

  let far: FloorView | null = null
  const text = (el: HTMLElement, t: string) => {
    if (el.textContent !== t) el.textContent = t
  }
  const render = () => {
    const peer = far && state.peerOf(far.id)
    there.classList.toggle('hidden', !peer)
    if (peer && far) {
      there.style.setProperty('--peer', peer.color)
      text(where, `Você está em ${peer.name}, no andar ${far.name}. ${THERE[state.paired.level(peer.id)]}`)
    }
    const line = watchersLine(state.remote.peers)
    seen.classList.toggle('hidden', !line)
    if (line) text(who, `${line}.`)
  }
  state.onChange(render)
  render()
  return {
    floor: (f) => {
      far = f
      render()
    },
  }
}
