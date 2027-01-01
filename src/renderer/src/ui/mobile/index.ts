import qrcode from 'qrcode-generator'
import { formatCode } from '@shared/remote'
import type { MobileOffer, MobilePhone } from '@shared/types'
import type { State } from '../../state'
import { announce, keepFocus } from '../a11y'
import { openCoffee } from '../coffee'
import { countdown } from '../computers/text'
import { h, icon, timeAgo } from '../dom'
import { cleanError, confirmDialog } from '../modals'
import './mobile.css'

// Configurações → Celular: turns the office in the phone's browser on, shows the QR code that lets
// one phone in, and the phones that are in.

type Toast = (text: string, kind?: 'info' | 'ok' | 'err') => void

/** This page is the phone's: it sees the tab, and the computer keeps the switches. */
const onMobilePage = () => document.body.classList.contains('mobile')

const SVG = 'http://www.w3.org/2000/svg'

/** The address as a QR code, one square per dark module. */
function qr(url: string): HTMLElement {
  const code = qrcode(0, 'M')
  code.addData(url)
  code.make()
  const n = code.getModuleCount()
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`)
  svg.setAttribute('shape-rendering', 'crispEdges')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', d)
  path.setAttribute('fill', '#000')
  svg.append(path)
  const el = h('div', { class: 'mob-qr', role: 'img', 'aria-label': 'QR code que abre o escritório no celular' })
  el.append(svg)
  return el
}

const seen = (p: MobilePhone): string => {
  if (p.online) return 'Conectado agora'
  const ago = timeAgo(p.seenAt)
  return ago === 'agora' ? 'Visto agora há pouco' : `Visto há ${ago}`
}

/** `leave` = another tab opened: the code only works while it is on the screen. */
export function mobilePanel(root: HTMLElement, state: State, toast: Toast): { el: HTMLElement; leave(): void; dispose(): void } {
  const fail = (err: unknown) => toast(cleanError(err), 'err')
  const body = h('div', { class: 'bridge-box' })
  const reader = onMobilePage()
  let offer: MobileOffer | null = null
  /** The phones of before the code: the new one is who just used it. */
  let before = new Set<string>()
  let clock: ReturnType<typeof setInterval> | null = null
  let busy = false
  let drawn = ''

  const drop = (tell: boolean) => {
    if (clock) clearInterval(clock)
    clock = null
    if (offer && tell) void window.office.mobileCancelOffer().catch(fail)
    offer = null
  }

  const showCode = async () => {
    if (!state.mobile.url) return
    drop(false)
    before = new Set(state.mobile.phones.map((p) => p.id))
    try {
      offer = await window.office.mobileOffer()
    } catch (err) {
      fail(err)
    }
    render()
  }

  const turn = async (on: boolean) => {
    if (busy) return
    busy = true
    render()
    try {
      if (!on) drop(true)
      const m = await window.office.mobileEnable(on)
      // The first time, the next step is always the code.
      if (m.url && !m.phones.length) await showCode()
    } catch (err) {
      fail(err)
    } finally {
      busy = false
      render()
    }
  }

  const forget = async (p: MobilePhone) => {
    const yes = await confirmDialog(root, {
      title: `Esquecer ${p.name}?`,
      text: 'A conexão cai agora. Para entrar de novo, esse celular vai precisar de outro QR code.',
      confirm: 'Esquecer',
      cancel: 'Manter',
      danger: true,
    })
    if (yes) window.office.mobileForget(p.id).catch(fail)
  }

  // ---------- pieces ----------

  const status = () => {
    const m = state.mobile
    const [dot, text] = m.url
      ? ['done', 'No ar, só para os seus aparelhos no Tailscale.']
      : m.starting || busy
        ? ['working', 'Abrindo o endereço no Tailscale…']
        : ['waiting', m.error ?? 'O endereço ainda não está pronto.']
    const { url, link } = m
    return [
      h('div', { class: 'bridge-status', role: 'status' }, h('span', { class: `dot dot-${dot}` }), h('span', {}, text)),
      url ? h('div', { class: 'field-hint mob-url' }, `Endereço: ${url}`) : null,
      !url && !m.starting && !reader
        ? h(
            'div',
            { class: 'bridge-row bridge-row-start' },
            link ? h('button', { class: 'btn', type: 'button', 'data-focus-key': 'fix', onclick: () => void window.office.openExternal(link).catch(fail) }, icon('external', 14), 'Abrir a página do Tailscale que resolve') : null,
            h('button', { class: 'btn', type: 'button', disabled: busy, 'data-focus-key': 'retry', onclick: () => void turn(true) }, icon('reset', 14), 'Tentar de novo'),
          )
        : null,
    ]
  }

  const code = (o: MobileOffer) => {
    const left = h('b', { class: 'code-left' }, countdown(o.expiresAt, Date.now()))
    clock = setInterval(() => {
      left.textContent = countdown(o.expiresAt, Date.now())
      if (Date.now() < o.expiresAt) return
      drop(false)
      render()
    }, 500)
    return h(
      'div',
      { class: 'mob-offer' },
      qr(o.url),
      h(
        'div',
        {},
        h(
          'ol',
          { class: 'mob-steps' },
          h('li', {}, 'No celular, instale o Tailscale e entre com a mesma conta deste computador.'),
          h('li', {}, 'Aponte a câmera para o QR code e abra o link.'),
          h('li', {}, 'Para virar um app e receber avisos: Compartilhar → Adicionar à Tela de Início.'),
        ),
        h('p', { class: 'mob-code' }, 'Ou digite', h('b', { 'aria-label': `Código ${o.code.split('').join(' ')}` }, formatCode(o.code))),
        h('p', { class: 'field-hint' }, 'Vale por ', left, ', para um celular só. Quem usa este código comanda o escritório: não mande por mensagem.'),
      ),
    )
  }

  const phones = () => {
    const list = state.mobile.phones
    if (!list.length) return null
    return h(
      'div',
      { class: 'mob-phones' },
      ...list.map((p) =>
        h(
          'div',
          { class: 'mob-phone' },
          icon('phone', 18),
          h('span', { class: 'mob-phone-text' }, h('b', {}, p.name), h('small', {}, `${seen(p)}${p.push ? ' · recebe avisos' : ''}`)),
          p.online ? h('span', { class: 'dot dot-done' }) : null,
          reader ? null : h('button', { class: 'btn btn-small btn-danger-soft', type: 'button', 'data-focus-key': `forget:${p.id}`, onclick: () => void forget(p) }, 'Esquecer'),
        ),
      ),
    )
  }

  const off = () => [
    h('p', { class: 'field-hint' }, 'O endereço só abre nos aparelhos da sua conta do Tailscale, com a conversa cifrada. Cada celular entra com um QR code, uma vez só. Dá para desligar ou esquecer um celular a qualquer hora.'),
    h('p', { class: 'field-hint' }, 'O HTTPS do Tailscale põe o nome deste computador num registro público de certificados. Ele não dá acesso a nada; para usar outro nome, troque no Tailscale antes de ativar.'),
    reader ? null : h('div', { class: 'bridge-row bridge-row-start' }, h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, 'data-focus-key': 'on', onclick: () => void turn(true) }, icon('phone', 16), 'Ativar mobile')),
  ]

  const on = () => [
    ...status(),
    offer ? code(offer) : null,
    phones(),
    reader
      ? h('p', { class: 'field-hint' }, 'Ligar, parear e esquecer celulares só dá na tela do computador.')
      : h(
          'div',
          { class: 'bridge-row bridge-row-start' },
          state.mobile.url && !offer
            ? h('button', { class: `btn${state.mobile.phones.length ? '' : ' btn-primary'}`, type: 'button', 'data-focus-key': 'code', onclick: () => void showCode() }, icon('plus', 15), state.mobile.phones.length ? 'Conectar outro celular' : 'Mostrar o QR code')
            : null,
          h('button', { class: 'btn btn-danger-soft', type: 'button', disabled: busy, 'data-focus-key': 'off', onclick: () => void turn(false) }, icon('power', 14), 'Desativar mobile'),
        ),
    reader
      ? null
      : h(
          'div',
          { class: 'bridge-row' },
          h('span', { class: 'field-hint' }, 'O celular abre o que está neste computador: com ele dormindo ou com o app fechado, não há o que abrir.'),
          h('button', { class: 'btn btn-small', type: 'button', 'data-focus-key': 'coffee', onclick: () => openCoffee(root, state, toast) }, icon('coffee', 14), 'Manter acordado'),
        ),
  ]

  // ---------- drawing ----------

  const render = () => {
    const m = state.mobile
    if (offer) {
      const fresh = m.phones.find((p) => !before.has(p.id))
      if (fresh) {
        drop(false)
        announce(`${fresh.name} entrou no escritório.`)
      } else if (!m.url) drop(true)
    }
    const key = JSON.stringify([m, offer?.code, busy])
    if (key === drawn) return
    drawn = key
    if (clock) clearInterval(clock)
    clock = null
    const parts: (HTMLElement | null)[] = [
      h('div', { class: 'bridge-title' }, icon('phone', 16), 'Celular'),
      h('p', { class: 'field-hint' }, 'O escritório inteiro no navegador do celular: veja os agentes, responda aos pedidos, mande tarefas, use o Chat, o Quadro e o resto, como se estivesse aqui.'),
      ...(m.on ? on() : off()),
    ]
    keepFocus(body, () => body.replaceChildren(...parts.filter((x) => x !== null)))
  }

  const stop = state.onChange(render)
  render()
  return {
    el: h('div', { class: 'set-sections' }, body),
    leave: () => {
      if (!offer) return
      drop(true)
      render()
    },
    dispose: () => {
      stop()
      drop(true)
    },
  }
}

/** A phone that came in is news for whoever is at the computer: it may not be theirs. */
export function watchPhones(state: State, toast: Toast): void {
  let known = new Set(state.mobile.phones.map((p) => p.id))
  state.onChange(() => {
    const now = state.mobile.phones
    for (const p of now) if (!known.has(p.id)) toast(`${p.name} entrou no escritório. Não foi você? Tire em Configurações → Celular.`, 'ok')
    known = new Set(now.map((p) => p.id))
  })
}
