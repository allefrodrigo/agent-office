import { isMedia, linksIn } from '@shared/computer'
import type { ComputerItem } from '@shared/types'
import { h, icon } from '../dom'
import { clockOf, type Desk, type DeskApp } from './desk'
import { emptyState, type Win, type Windows } from './windows'

/** Commands kept on screen, and lines of output shown before "mostrar tudo". */
const MAX_BLOCKS = 120
const FOLD_LINES = 16

/** The agent's terminal: each command with its output, the searches in the folder and the other tools. */
export class TerminalApp implements DeskApp {
  readonly win: Win
  private list = h('div', { class: 'pc-term', tabindex: 0, 'aria-label': 'Comandos e saídas' })
  private blocks = new Map<string, HTMLElement>()
  private unfolded = new Set<string>()
  private stick = true

  constructor(
    private desk: Desk,
    windows: Windows,
  ) {
    this.win = windows.add('terminal', 'Terminal', { x: 0.4, y: 0.42, w: 0.5, h: 0.56 })
    this.win.body.append(this.list)
    this.list.addEventListener('scroll', () => (this.stick = this.list.scrollTop + this.list.clientHeight >= this.list.scrollHeight - 24))
    // hidden windows have no height: the end is found again when it shows
    new ResizeObserver(() => this.stick && this.toEnd()).observe(this.list)
    this.reset()
  }

  reset(): void {
    this.blocks.clear()
    this.unfolded.clear()
    this.list.replaceChildren(emptyState('Nenhum comando ainda', 'O que o agente rodar aparece aqui, com a saída.'))
  }

  update(items: ComputerItem[]): void {
    for (const it of items.slice(-MAX_BLOCKS)) {
      if (it.kind !== 'command' && it.kind !== 'find' && it.kind !== 'tool') continue
      if (!this.blocks.size) this.list.replaceChildren()
      this.put(it)
    }
    while (this.blocks.size > MAX_BLOCKS) {
      const [id, el] = this.blocks.entries().next().value!
      el.remove()
      this.blocks.delete(id)
    }
    if (this.stick) this.toEnd()
  }

  show(item: ComputerItem, live: boolean): HTMLElement | null {
    if (live) {
      this.stick = true
      this.toEnd()
    }
    return this.blocks.get(item.id)?.querySelector<HTMLElement>('.pc-cmd') ?? null
  }

  private toEnd(): void {
    this.list.scrollTop = this.list.scrollHeight
  }

  private put(it: ComputerItem): void {
    const el = this.block(it)
    const old = this.blocks.get(it.id)
    if (old) old.replaceWith(el)
    else this.list.append(el)
    this.blocks.set(it.id, el)
  }

  private block(it: ComputerItem): HTMLElement {
    const state = it.isError ? ' err' : it.done ? '' : ' run'
    if (it.kind === 'tool') {
      return h('div', { class: `pc-blk pc-blk-tool${state}` }, h('div', { class: 'pc-cmd' }, icon('plug', 12), h('span', {}, it.label)), it.isError && it.output ? this.output(it, it.output) : null)
    }
    const command = it.kind === 'command' ? it.command : it.kind === 'find' ? it.query : ''
    const output = it.kind === 'command' || it.kind === 'find' ? it.output : ''
    return h(
      'div',
      { class: `pc-blk${state}` },
      it.kind === 'command' && it.note ? h('div', { class: 'pc-note' }, `# ${it.note}`) : null,
      h(
        'div',
        { class: 'pc-cmd', title: clockOf(it.t) },
        h('span', { class: 'pc-ps', 'aria-hidden': 'true' }, '$'),
        h('code', {}, command),
        h('button', { type: 'button', class: 'pc-tool pc-cmd-copy', title: 'Copiar o comando', 'aria-label': 'Copiar o comando', onclick: () => this.desk.copy(command, 'Comando copiado.') }, icon('copy', 12)),
      ),
      output.trim() ? this.output(it, output) : null,
      it.done ? null : h('div', { class: 'pc-caret', role: 'status', 'aria-label': 'Rodando' }),
    )
  }

  private output(it: ComputerItem, text: string): HTMLElement {
    const lines = text.replace(/\s+$/, '').split('\n')
    const fold = lines.length > FOLD_LINES + 4 && !this.unfolded.has(it.id)
    const pre = h('pre', { class: 'pc-out' })
    // the end is what tells how it went
    this.linkify(pre, (fold ? lines.slice(-FOLD_LINES) : lines).map((l) => (l.length > 1500 ? l.slice(0, 1500) + ' …' : l)).join('\n'))
    if (!fold) return pre
    return h(
      'div',
      {},
      h(
        'button',
        {
          type: 'button',
          class: 'pc-more',
          onclick: () => {
            this.unfolded.add(it.id)
            this.stick = false
            this.put(it)
          },
        },
        `Mostrar as ${(lines.length - FOLD_LINES).toLocaleString('pt-BR')} linhas de cima`,
      ),
      pre,
    )
  }

  /** Addresses open in the agent's browser; pictures and videos, in Imagens. */
  private linkify(pre: HTMLElement, text: string): void {
    let at = 0
    for (const m of text.matchAll(/https?:\/\/[^\s<>"'`]+|(?:\.{0,2}\/)?[\w@.~-]+(?:\/[\w@.~+-]+)*\.(?:png|jpe?g|webp|gif|mp4|mov|webm)\b/gi)) {
      const web = /^https?:/i.test(m[0])
      const target = web ? linksIn(m[0])[0] : isMedia(m[0]) ? m[0] : undefined
      if (!target) continue
      pre.append(text.slice(at, m.index))
      pre.append(h('button', { type: 'button', class: 'pc-link', onclick: () => (web ? this.desk.openLink(target) : this.desk.openFile(target)) }, target))
      at = m.index + target.length
    }
    pre.append(text.slice(at))
  }
}
