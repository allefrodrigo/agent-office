import { listTime } from '@shared/bots-view'
import { runCells, runsSummary, type RunCell } from '@shared/chat-nav'
import type { Bot } from '@shared/types'
import { h } from '../dom'

// A faixa das últimas rodadas, sob o cabeçalho do fio: um quadradinho por rodada, da mais velha à
// mais nova, na cor de como terminou. Vale para qualquer bot (quando, o que disparou, como foi,
// tempo e custo no título); clicar leva à rodada no fio.

/** Squares shown: enough for a week of a twice-a-day bot. */
const CELLS = 14

export class RunsStrip {
  readonly el: HTMLElement
  private key = ''

  constructor(private open: (cell: RunCell) => void) {
    this.el = h('div', { class: 'ch-runs', hidden: true })
  }

  render(bot: Bot | undefined): void {
    if (!bot?.runs.length) {
      this.el.hidden = true
      this.key = ''
      return
    }
    const cells = runCells(bot.runs, CELLS)
    const key = `${bot.id}|${cells.map((c) => `${c.id}:${c.status}:${c.at}`).join(',')}|${Math.floor(Date.now() / 60_000)}`
    this.el.hidden = false
    if (key === this.key) return
    this.key = key
    const newest = cells[cells.length - 1]
    this.el.replaceChildren(
      h('span', { class: 'ch-runs-title' }, 'Últimas rodadas'),
      h(
        'div',
        { class: 'ch-runs-cells', role: 'group', 'aria-label': `Últimas ${cells.length} rodadas, da mais antiga à mais nova` },
        cells.map((c) =>
          h('button', {
            type: 'button',
            class: `ch-run-cell s-${c.status}`,
            title: c.label,
            'aria-label': c.label,
            onclick: () => this.open(c),
          }),
        ),
      ),
      h('span', { class: 'ch-runs-sum' }, `${runsSummary(cells)} · última ${listTime(newest.at)}`),
    )
  }
}
