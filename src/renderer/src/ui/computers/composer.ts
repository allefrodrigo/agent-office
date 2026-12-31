import { ATTACH_LIMITS, formatBytes, kindFromName } from '@shared/attachments'
import { FAR_LIMITS } from '@shared/remote-calls'
import type { AttachmentInput } from '@shared/types'
import { h, icon } from '../dom'
import { cleanError } from '../modals/common'
import { toBase64, type PendingFile } from '../panel/helpers'
import { MicButton } from '../voice'

/** The message box of an agent on a paired computer. `send` resolves once the other side took the message. */
export function farComposer(opts: { send(text: string, files: AttachmentInput[]): Promise<void>; toast(text: string, kind?: 'info' | 'ok' | 'err'): void }): {
  el: HTMLElement
  input: HTMLTextAreaElement
  /** null = open; a text = why nothing can be sent now. What was typed stays. */
  block(reason: string | null): void
  /** Something here was not sent yet. */
  holds(): boolean
} {
  let files: PendingFile[] = []
  let sending = false
  let blocked = false
  const input = h('textarea', { class: 'composer-input', rows: 2, maxlength: FAR_LIMITS.message, placeholder: 'Mande uma instrução…', 'aria-label': 'Mensagem para o agente (Enter envia, Shift+Enter quebra a linha)' })
  const chips = h('div', { class: 'composer-files hidden' })
  const picker = h('input', { type: 'file', multiple: true, class: 'hidden' })
  // The placeholder is hidden behind what was typed, which is when the reason matters.
  const why = h('div', { class: 'field-hint hidden', role: 'status' })
  const go = h('button', { class: 'btn btn-primary btn-icon', type: 'button', title: 'Enviar (Enter)', 'aria-label': 'Enviar', onclick: () => void send() }, icon('send', 16))

  const paint = () => {
    chips.classList.toggle('hidden', !files.length)
    chips.replaceChildren(
      ...files.map((f) =>
        h(
          'span',
          { class: 'file-chip', title: f.name },
          icon(f.kind === 'image' ? 'image' : 'file', 13),
          h('span', { class: 'file-chip-name' }, f.name),
          h('span', { class: 'file-chip-size' }, formatBytes(f.file.size)),
          h('button', { class: 'file-chip-x', type: 'button', title: 'Remover anexo', 'aria-label': `Remover ${f.name}`, onclick: () => ((files = files.filter((x) => x !== f)), paint()) }, icon('x', 12)),
        ),
      ),
    )
    go.disabled = sending || blocked
  }

  const attach = (list: File[]) => {
    for (const file of list) {
      if (files.length >= ATTACH_LIMITS.count) return opts.toast(`Dá para mandar até ${ATTACH_LIMITS.count} anexos por vez.`, 'err')
      const path = window.office.pathForFile(file)
      const key = path || `${file.type}:${file.size}:${file.lastModified}`
      if (files.some((f) => f.key === key)) continue
      if (files.reduce((n, f) => n + f.file.size, file.size) > FAR_LIMITS.bytes) {
        opts.toast(`Para outro computador, os anexos somam até ${formatBytes(FAR_LIMITS.bytes)}. ${file.name} ficou fora.`, 'err')
        continue
      }
      files.push({ id: crypto.randomUUID(), key, file, name: file.name || 'anexo', path, kind: kindFromName(file.name, file.type) })
    }
    paint()
  }

  const send = async () => {
    const text = input.value.trim()
    if ((!text && !files.length) || sending || blocked) return
    if (text.startsWith('!')) return opts.toast('Comando com "!" só roda no computador dele. Peça ao agente com palavras.', 'err')
    const going = files
    sending = true
    paint()
    try {
      await opts.send(text, await Promise.all(going.map(async (f) => (f.path ? { name: f.name, mime: f.file.type, path: f.path } : { name: f.name, mime: f.file.type, dataBase64: await toBase64(f.file) }))))
      // Cleared only once it went, so a refused message can be fixed and sent again.
      if (input.value.trim() === text) input.value = ''
      files = files.filter((f) => !going.includes(f))
    } catch (err) {
      opts.toast(cleanError(err), 'err')
    } finally {
      sending = false
      paint()
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return
    e.stopPropagation()
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
    e.preventDefault()
    void send()
  })
  input.addEventListener('paste', (e) => {
    const list = [...(e.clipboardData?.files ?? [])]
    if (!list.length) return
    e.preventDefault()
    attach(list)
  })
  picker.addEventListener('change', () => {
    attach([...(picker.files ?? [])])
    picker.value = ''
  })
  const el = h(
    'div',
    { class: 'composer far-composer' },
    why,
    chips,
    h('div', { class: 'composer-row' }, h('button', { class: 'btn btn-icon', type: 'button', title: 'Anexar imagem, PDF ou texto (ou arraste, ou cole)', 'aria-label': 'Anexar', onclick: () => picker.click() }, icon('clip', 16)), input, new MicButton(input).el, go),
    picker,
  )
  el.addEventListener('dragover', (e) => e.preventDefault())
  el.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    attach([...(e.dataTransfer?.files ?? [])])
  })
  return {
    el,
    input,
    block: (reason) => {
      blocked = !!reason
      why.textContent = reason ?? ''
      why.classList.toggle('hidden', !blocked)
      el.classList.toggle('far-blocked', blocked)
      go.disabled = sending || blocked
    },
    holds: () => sending || !!input.value.trim() || !!files.length,
  }
}
