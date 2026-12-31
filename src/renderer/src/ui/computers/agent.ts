import { helperActivity } from '@shared/describe'
import type { State } from '../../state'
import { h, icon, timeAgo } from '../dom'
import { renderMarkdown } from '../markdown'
import { modal } from '../modals'
import { portrait } from '../portrait'

// The card of an agent on a paired computer: what it is doing, what it waits for, its last result.
// It only shows. Answering, talking and dismissing happen on its own computer.

const STATUS = { starting: 'Chegando', working: 'Trabalhando', waiting: 'Esperando resposta', done: 'Terminou', idle: 'Livre', error: 'Com problema', stopped: 'Parado' } as const

export function openFarAgent(root: HTMLElement, state: State, id: string, goTo: (id: string) => void): void {
  if (!state.person(id)) return
  root.querySelector('.backdrop-far')?.remove()
  const body = h('div', { class: 'far-card' })
  let drawn = ''
  const close = () => {
    off()
    el.remove()
  }
  const render = () => {
    const a = state.person(id)
    const peer = state.peerOf(id)
    // It left, its floor is hidden now or the connection fell: nothing true left to show.
    if (!a || !peer) return close()
    const { requests, results } = state.farItems(id)
    const key = JSON.stringify([a, peer.name, requests, results])
    if (key === drawn) return
    drawn = key
    const floor = state.floors[state.floorOf(a) - 1]
    const helpers = a.subagents ?? []
    const last = results.at(-1)
    body.replaceChildren(
      h(
        'div',
        { class: 'far-head' },
        portrait(a.look, 48),
        h(
          'div',
          { class: 'far-who' },
          h('div', { class: 'far-name' }, h('span', { class: `dot dot-${a.status}` }), a.name, h('span', { class: 'chip chip-peer', style: `--peer:${peer.color}` }, peer.name)),
          h('div', { class: 'far-line' }, [requests.length ? STATUS.waiting : STATUS[a.status], floor?.name].filter(Boolean).join(' · ')),
        ),
      ),
      requests.length ? '' : h('p', { class: 'far-activity' }, a.activity || 'Sem atividade agora.'),
      ...(requests.length
        ? [h('div', { class: 'far-block far-wait' }, h('b', {}, requests.length === 1 ? 'Espera uma resposta' : `Espera ${requests.length} respostas`), h('ul', {}, ...requests.map((r) => h('li', {}, r.title, h('small', {}, ` ${timeAgo(r.createdAt)}`)))), h('small', {}, `Responda em ${peer.name}.`))]
        : []),
      ...(helpers.length ? [h('div', { class: 'far-block' }, h('b', {}, helpers.length === 1 ? '1 ajudante' : `${helpers.length} ajudantes`), h('ul', {}, ...helpers.slice(0, 8).map((s) => h('li', {}, s.description, h('small', {}, ` ${helperActivity(s)}`)))))] : []),
      ...(last ? [h('div', { class: `far-block${last.isError ? ' far-error' : ''}` }, h('b', {}, last.isError ? 'Deu problema' : 'Último resultado'), h('div', { class: 'far-result' }, renderMarkdown(last.text)))] : []),
      h('p', { class: 'field-hint' }, icon('eye', 14), ` Você está só vendo. Quem manda neste agente é ${peer.name}.`),
    )
  }
  const el = modal(
    'Agente em outro computador',
    [body],
    [
      h('button', { class: 'btn', type: 'button', onclick: () => (close(), goTo(id)) }, icon('eye', 14), 'Ver no mapa'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => close() }, 'Fechar'),
    ],
    () => close(),
  )
  el.classList.add('backdrop-far')
  const off = state.onChange(render)
  root.append(el)
  render()
}
