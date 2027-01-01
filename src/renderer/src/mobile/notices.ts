import { h } from '../ui/dom'
import type { OfficeActions } from './hook'
import type { PhoneOffice } from './office'

// "Avisos neste celular": Web Push, asked for by the player, and what a tap on a notification opens.

/** iOS only notifies for a page on the home screen. */
const installed = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const apple = /iPhone|iPad/.test(navigator.userAgent)

function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export function mountNotices(phone: PhoneOffice, a: OfficeActions): { row(): HTMLElement; off(): Promise<void> } {
  const possible = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  let on = !!phone.line.ready?.push
  phone.onReady((r) => (on = r.push))

  const open = (to: { agentId?: string; itemId?: string; threadId?: string }) => {
    if (to.threadId) return a.chat(to.threadId)
    if (!to.agentId) return
    a.openItem(to.agentId, to.itemId)
    a.focusAgent(to.agentId)
  }
  // The page was open: the service worker hands the tap over.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const to = (e.data as { open?: unknown } | null)?.open
    if (to && typeof to === 'object') open(to)
  })
  // It was closed: the tap opened it with the place in the address.
  const asked = new URLSearchParams(location.search)
  if (asked.size) {
    history.replaceState(null, '', '/')
    setTimeout(() => open({ agentId: asked.get('agentId') ?? undefined, itemId: asked.get('itemId') ?? undefined, threadId: asked.get('threadId') ?? undefined }), 600)
  }

  const turnOn = async () => {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('O celular não deixou. Libere os avisos do Agent Office nos ajustes do sistema.')
    const reg = await navigator.serviceWorker.ready
    const vapid = phone.line.ready?.vapid
    if (!vapid) throw new Error('Sem conexão com o computador. Tente de novo.')
    // A subscription made for another office (another key) cannot be used by this one.
    await (await reg.pushManager.getSubscription())?.unsubscribe()
    const sub = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(vapid) })).toJSON()
    phone.line.say({ t: 'push', sub: { endpoint: sub.endpoint!, p256dh: sub.keys!.p256dh, auth: sub.keys!.auth } })
    on = true
  }
  const off = async () => {
    phone.line.say({ t: 'push', sub: null })
    on = false
    await (await (await navigator.serviceWorker?.ready)?.pushManager?.getSubscription())?.unsubscribe()
  }

  return {
    off: async () => {
      if (on && possible) await off()
    },
    row: () => {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement
      box.checked = on
      const hint = possible
        ? 'Chega quando um agente pede permissão ou termina, com o celular bloqueado.'
        : apple && !installed()
          ? 'No iPhone, toque em Compartilhar → Adicionar à Tela de Início e abra por lá para ligar os avisos.'
          : 'Este navegador não recebe avisos.'
      box.disabled = !possible
      box.addEventListener('change', async () => {
        box.disabled = true
        try {
          await (box.checked ? turnOn() : off())
        } catch (err) {
          a.toast(err instanceof Error ? err.message : String(err), 'err')
        }
        box.checked = on
        box.disabled = false
      })
      return h('label', { class: 'mb-switch' }, h('span', {}, h('b', {}, 'Avisos neste celular'), h('small', {}, hint)), box)
    },
  }
}
