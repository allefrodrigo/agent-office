import { h, icon } from './dom'

// On a phone (src/renderer/src/mobile) a window with a list beside its detail shows one of them at a
// time: the class `at-main` on the window's box brings the detail to the front (mobile/windows.css).

/** The page is on a phone's screen. Always false on the computer. */
export const onPhone = (): boolean => document.body.classList.contains('phone')

/** The page is in a browser, on a phone or tablet of any size: what it uses (microphone, files) is of that device. */
export const inBrowser = (): boolean => typeof document !== 'undefined' && document.body.classList.contains('mobile')

/** From the detail back to the list. Only the phone shows it, and its back gesture presses it. */
export function phoneBack(label: string, back: () => void): HTMLButtonElement {
  return h('button', { class: 'phone-back', type: 'button', title: label, 'aria-label': label, onclick: back }, icon('chevron', 22))
}

/** Closes the window from its list, whose close button is in the detail. Only the phone shows it. */
export function phoneClose(label: string, close: () => void): HTMLButtonElement {
  return h('button', { class: 'phone-close', type: 'button', title: label, 'aria-label': label, onclick: close }, icon('x', 20))
}
