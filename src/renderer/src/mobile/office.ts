import { catchUp, MOBILE_RULES, mobileRule, type MobileMethod } from '@shared/mobile'
import { officeCalls } from '@shared/office-calls'
import { setMediaBase } from '@shared/creative'
import type { OfficeAPI, OfficeEvent, OfficeState } from '@shared/types'
import { boxSheet, closeAsk, copyNow, offerFile, showAsk, showFolder } from './asks'
import { Line, type LineState, type Ready } from './line'

/**
 * `window.office` on the phone: every function of the preload, over the line to the computer. The
 * page does not know the difference, so what the window does, the phone does.
 */

/** What the phone answers by itself. */
const HERE: { [K in MobileMethod]?: OfficeAPI[K] } = {
  // No path: the composer sends the file's bytes.
  pathForFile: () => '',
  copyText: (text) => copyNow(text),
  openExternal: async (url) => {
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener')
  },
  // getUserMedia asks, in the browser.
  micAccess: async () => true,
  devMeetingWav: async () => null,
  presence: () => undefined,
  petInteractive: () => undefined,
  petFocus: () => undefined,
  // The strip on the bottom of the computer's screen.
  petEnter: async () => undefined,
  petLeave: async () => undefined,
  petGeometry: async () => null,
}

export interface PhoneOffice {
  office: OfficeAPI
  line: Line
  /** Online, offline, or so long away that the page must start over. */
  onState(cb: (s: LineState) => void): void
  onReady(cb: (r: Ready) => void): void
  /** A line for the player, from here and not from the computer. */
  onSay(cb: (text: string, kind: 'info' | 'err') => void): void
  /** Takes the page from what it shows (`old`) to the office of now without loading it again. */
  refresh(old: OfficeState): Promise<void>
  /** As if the computer had sent it. */
  emit(e: OfficeEvent): void
}

export function phoneOffice(): PhoneOffice {
  const listeners = new Set<(e: OfficeEvent) => void>()
  const states = new Set<(s: LineState) => void>()
  const readies = new Set<(r: Ready) => void>()
  let say: (text: string, kind: 'info' | 'err') => void = () => undefined
  const emit = (e: OfficeEvent) => {
    for (const l of [...listeners]) l(e)
  }

  const line = new Line(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/line`, {
    state: (s) => states.forEach((cb) => cb(s)),
    ready: (r) => readies.forEach((cb) => cb(r)),
    refused: () => location.replace('/'),
    message: (m) => {
      if (m.t === 'ev') emit(m.e)
      else if (m.t === 'ask') showAsk(m.id, m.ask, { answer: (id, v) => line.say({ t: 'answer', id, v }), walk: (id, path) => line.say({ t: 'walk', id, path }) })
      else if (m.t === 'over') {
        closeAsk(m.id)
        say('Essa pergunta passou para a tela do computador.', 'info')
      } else if (m.t === 'folder') showFolder(m.id, m.at, m.error)
      else if (m.t === 'get') void offerFile(m.token, m.name).catch((err: Error) => say(err.message, 'err'))
    },
  })

  const calls = officeCalls(
    async (method, ...a) => {
      const v = await line.call(method, a)
      if (mobileRule(method) === 'there') say('Abri na tela do computador.', 'info')
      return v as never
    },
    (method, ...a) => line.say({ t: 'send', m: method, a }),
  )
  const office = { ...calls, ...HERE } as OfficeAPI
  for (const [name, rule] of Object.entries(MOBILE_RULES)) {
    if (rule === 'no') Object.assign(office, { [name]: () => Promise.reject(new Error('Isso só dá para fazer no computador.')) })
  }

  office.onEvent = (cb) => {
    listeners.add(cb)
    return () => listeners.delete(cb)
  }
  const leaving = async (run: () => Promise<void>) => {
    const r = await boxSheet({ message: 'Fechar o Agent Office no computador?', detail: 'O celular perde a conexão até alguém abrir o app de novo no computador.', buttons: ['Fechar lá', 'Cancelar'], danger: true })
    if (r.response === 0) await run()
  }
  const { quitApp, quitNow } = office
  office.quitApp = () => leaving(() => quitApp())
  office.quitNow = () => leaving(() => quitNow())
  setMediaBase('/media/')

  return {
    office,
    line,
    emit,
    onState: (cb) => void states.add(cb),
    onReady: (cb) => void readies.add(cb),
    onSay: (cb) => (say = cb),
    refresh: async (old) => {
      for (const e of catchUp(old, await office.getState())) emit(e)
    },
  }
}
