import type { FolderView, MobileAsk } from '@shared/mobile'
import { h, icon } from '../ui/dom'
import { modal } from '../ui/modals/common'

// The computer's native windows, on the phone: questions, the folder picker, the file picker and "copy".

export interface AskLine {
  answer(id: string, v: unknown): void
  walk(id: string, path: string): void
}

/** Above every window of the app, whatever is open. */
const layer = (): HTMLElement => document.getElementById('mobile-asks') ?? document.body.appendChild(h('div', { id: 'mobile-asks' }))

const walks = new Map<string, (at: FolderView, error?: string) => void>()

/** The answer to a `walk`. */
export const showFolder = (id: string, at: FolderView, error?: string): void => walks.get(id)?.(at, error)

/** How to close each question on the screen. */
const boxes = new Map<string, () => void>()

/** The computer does not wait for this answer any more. */
export const closeAsk = (id: string): void => boxes.get(id)?.()

export function showAsk(id: string, ask: MobileAsk, line: AskLine): void {
  if (ask.kind === 'box')
    return void boxSheet(ask, (close) => boxes.set(id, close)).then((v) => {
      boxes.delete(id)
      line.answer(id, v)
    })
  if (ask.kind === 'folder') return folderSheet(id, ask, line)
  if (ask.kind === 'files') return filesSheet(id, ask, line)
  copySheet(ask.text)
  line.answer(id, true)
}

type Box = Omit<Extract<MobileAsk, { kind: 'box' }>, 'kind'>

/** A question with its buttons. Closing it is the cancel button. */
export function boxSheet(ask: Box, closer?: (close: () => void) => void): Promise<{ response: number; checked: boolean }> {
  return new Promise((resolve) => {
    const cancel = ask.cancelId ?? ask.buttons.length - 1
    const check = ask.checkboxLabel ? (h('input', { type: 'checkbox' }) as HTMLInputElement) : null
    if (check) check.checked = !!ask.checkboxChecked
    const finish = (response: number) => {
      el.remove()
      resolve({ response, checked: !!check?.checked })
    }
    const main = ask.buttons.findIndex((_, i) => i !== cancel)
    const buttons = ask.buttons.map((text, i) =>
      h('button', { class: `btn${i === cancel && ask.buttons.length > 1 ? '' : i === main || ask.buttons.length === 1 ? (ask.danger && ask.buttons.length > 1 ? ' btn-danger-solid' : ' btn-primary') : ''}`, type: 'button', onclick: () => finish(i) }, text),
    )
    const el = modal(
      ask.message,
      [...(ask.detail ? [h('div', { class: 'confirm-text' }, ask.detail)] : []), ...(check ? [h('label', { class: 'check' }, check, ask.checkboxLabel!)] : [])],
      buttons,
      () => finish(cancel),
    )
    el.classList.add('sheet')
    layer().append(el)
    buttons[ask.defaultId ?? main]?.focus()
    closer?.(() => finish(cancel))
  })
}

function folderSheet(id: string, ask: Extract<MobileAsk, { kind: 'folder' }>, line: AskLine): void {
  let here = ask.at
  const path = h('div', { class: 'folder-path' })
  const list = h('div', { class: 'folder-list', role: 'list' })
  const note = h('div', { class: 'folder-note', role: 'alert' })
  const choose = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => finish(here.path) }, 'Usar esta pasta')
  const go = (to: string) => {
    list.setAttribute('aria-busy', 'true')
    line.walk(id, to)
  }
  const row = (name: string, to: string, kind = 'folder') => h('button', { class: 'folder-row', type: 'button', role: 'listitem', onclick: () => go(to) }, icon(kind, 18), h('span', {}, name))
  const draw = () => {
    path.textContent = here.path
    list.removeAttribute('aria-busy')
    list.replaceChildren(
      ...(here.parent ? [row('Pasta de cima', here.parent, 'up')] : []),
      ...here.folders.map((f) => row(f.name, f.path)),
      ...(here.folders.length ? [] : [h('p', { class: 'folder-empty' }, 'Nenhuma pasta aqui dentro.')]),
    )
    list.scrollTop = 0
  }
  walks.set(id, (at, error) => {
    note.textContent = error ?? ''
    if (!error) here = { ...at, places: here.places }
    draw()
  })
  const finish = (v: string | null) => {
    walks.delete(id)
    el.remove()
    line.answer(id, v)
  }
  const places = h('div', { class: 'folder-places' }, ...(here.places ?? []).map((p) => h('button', { class: 'chip-btn', type: 'button', onclick: () => go(p.path) }, p.name)))
  const el = modal(ask.title, [places, path, note, list], [h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, 'Cancelar'), choose], () => finish(null))
  el.classList.add('sheet', 'sheet-tall')
  draw()
  layer().append(el)
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', csv: 'text/csv', json: 'application/json' }

function filesSheet(id: string, ask: Extract<MobileAsk, { kind: 'files' }>, line: AskLine): void {
  // Types and extensions: iOS looks at the first, and turns a HEIC photo into JPEG by them.
  const accept = [...new Set(ask.extensions.flatMap((e) => [MIME[e], `.${e}`]).filter(Boolean))].join(',')
  const input = h('input', { type: 'file', accept, multiple: ask.multi, class: 'sr-only', tabindex: -1 }) as HTMLInputElement
  const says = h('div', { class: 'confirm-text', role: 'status' }, 'O arquivo vai do celular para o computador.')
  const bar = h('progress', { class: 'up-bar hidden', max: 1, value: 0 }) as HTMLProgressElement
  const pick = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => input.click() }, ask.multi ? 'Escolher arquivos' : 'Escolher arquivo')
  let job: XMLHttpRequest | null = null
  let over = false
  const finish = (ok: boolean) => {
    if (over) return
    over = true
    job?.abort()
    el.remove()
    line.answer(id, ok)
  }
  const send = (file: File, done: number, total: number) =>
    new Promise<void>((resolve, reject) => {
      // XMLHttpRequest: fetch does not tell how much already went.
      const x = (job = new XMLHttpRequest())
      x.open('POST', `/upload?${new URLSearchParams({ ask: id, name: file.name })}`)
      x.upload.onprogress = (e) => (bar.value = (done + e.loaded) / total)
      x.onload = () => {
        if (x.status === 200) return resolve()
        let why = 'O arquivo não chegou ao computador. Tente de novo.'
        try {
          why = (JSON.parse(x.responseText) as { error?: string }).error ?? why
        } catch {
          // no reason came
        }
        reject(new Error(why))
      }
      x.onerror = () => reject(new Error('A conexão caiu no meio do envio. Tente de novo.'))
      x.send(file)
    })
  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])].slice(0, 50)
    if (!files.length) return
    pick.disabled = true
    bar.classList.remove('hidden')
    const total = files.reduce((n, f) => n + f.size, 0) || 1
    let done = 0
    try {
      for (const [i, f] of files.entries()) {
        says.textContent = files.length > 1 ? `Enviando ${i + 1} de ${files.length}…` : `Enviando ${f.name}…`
        await send(f, done, total)
        done += f.size
      }
      finish(true)
    } catch (err) {
      if (over) return
      says.textContent = (err as Error).message
      pick.disabled = false
      bar.classList.add('hidden')
      input.value = ''
    }
  })
  const el = modal(ask.title, [says, bar, input], [h('button', { class: 'btn', type: 'button', onclick: () => finish(false) }, 'Cancelar'), pick], () => finish(false))
  el.classList.add('sheet')
  layer().append(el)
  pick.focus()
}

/** The text came from the computer, after the tap: iOS only copies inside a new one. */
function copySheet(text: string): void {
  const copy = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => void copyNow(text).then(() => el.remove()) }, 'Copiar')
  const el = modal('Copiar para o celular', [h('pre', { class: 'copy-text' }, text.slice(0, 4_000))], [h('button', { class: 'btn', type: 'button', onclick: () => el.remove() }, 'Fechar'), copy], () => el.remove())
  el.classList.add('sheet')
  layer().append(el)
  copy.focus()
}

export async function copyNow(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}

/** A file the computer made for the phone: saved or shared by the phone's own sheet. */
export async function offerFile(token: string, name: string): Promise<void> {
  const r = await fetch(`/get/${encodeURIComponent(token)}`)
  if (!r.ok) throw new Error('O arquivo não chegou do computador. Exporte de novo.')
  const file = new File([await r.blob()], name)
  const url = URL.createObjectURL(file)
  const close = () => {
    el.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  const canShare = !!navigator.canShare?.({ files: [file] })
  const save = h('a', { class: `btn${canShare ? '' : ' btn-primary'}`, href: url, download: name, onclick: () => setTimeout(close, 300) }, 'Baixar')
  const share = canShare ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => void navigator.share({ files: [file] }).then(close, () => undefined) }, 'Salvar ou enviar') : null
  const el = modal('O arquivo está pronto', [h('div', { class: 'confirm-text' }, name)], [save, ...(share ? [share] : [])], close)
  el.classList.add('sheet')
  layer().append(el)
}
