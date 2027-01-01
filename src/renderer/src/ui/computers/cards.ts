import { inSight, REMOTE_LIMITS } from '@shared/remote'
import { FAR_LIMITS, type FarArgs, type FarFiles } from '@shared/remote-calls'
import type { RemoteRequest, RemoteResult } from '@shared/types'
import { commitHint, diffLines } from '../diff'
import { h, icon, timeAgo } from '../dom'
import { renderMarkdown } from '../markdown'
import { cleanError } from '../modals/common'

// What an agent of a paired computer brings to a player who commands it: requests to answer and
// results to receive. The other side checks every answer again (main/remote/commands.ts).

export interface CardActions {
  toast(text: string, kind?: 'info' | 'ok' | 'err'): void
  /** Name of the computer the agent is on. */
  where: string
}

const button = (cls: string, label: string, glyph: string | null, onclick: () => void) => h('button', { class: `btn ${cls}`, type: 'button', onclick }, glyph ? icon(glyph, 14) : null, label)

/** The first lines of a text from another computer: millions of them would freeze the page. */
function fitLines(text: string, rest = '… (há mais; não coube aqui)'): string {
  const lines = text.split('\n')
  return lines.length > FAR_LIMITS.lines ? [...lines.slice(0, FAR_LIMITS.lines), rest].join('\n') : text
}

/** While the answer travels, the card takes no other. */
function working(card: HTMLElement, job: Promise<unknown>, fail: (err: unknown) => void): void {
  const controls = [...card.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.disabled)
  for (const c of controls) c.disabled = true
  card.classList.add('far-sending')
  job.catch(fail).finally(() => {
    for (const c of controls) c.disabled = false
    card.classList.remove('far-sending')
  })
}

/** A request with everything it asks. Only "Permitir" and "Negar": "Sempre permitir" is given on its own computer. */
export function requestCard(r: RemoteRequest, a: CardActions): HTMLElement {
  const ask = r.ask!
  const card = h('div', { class: 'far-block far-wait far-ask', role: 'group', 'aria-label': r.title })
  const respond = (d: Omit<FarArgs['respond'], 'requestId'>) => working(card, window.office.farCall('respond', { requestId: r.id, ...d }), (err) => a.toast(cleanError(err), 'err'))
  const note = (placeholder: string) => {
    const el = h('input', { class: 'input', placeholder, maxlength: 2_000, 'aria-label': placeholder })
    el.addEventListener('keydown', (e) => e.stopPropagation())
    return el
  }
  const notes = [
    ask.context ? h('small', {}, ask.context) : null,
    ask.subagent !== undefined ? h('small', {}, ask.subagent ? `Pedido de um ajudante: ${ask.subagent}` : 'Pedido de um ajudante') : null,
  ]
  const head = (title: string) => h('div', { class: 'far-ask-head' }, h('b', {}, title), h('small', {}, timeAgo(r.createdAt)))
  // The other side marks what it cut; one that does not is not believed.
  const tall = [ask.plan, ask.detail].some((t) => (t?.split('\n').length ?? 0) > FAR_LIMITS.lines)
  const cut = ask.cut || tall ? h('div', { class: 'confirm-warn' }, icon('alert', 15), h('span', {}, `Não coube inteiro aqui. Leia e responda em ${a.where}, ou negue.`)) : null
  const buttons = (...els: (HTMLElement | null)[]) => h('div', { class: 'far-actions' }, ...els)

  if (r.kind === 'question') {
    const answers: { question: string; chosen: Set<string>; other: HTMLInputElement }[] = []
    const blocks = (ask.questions ?? []).map((q) => {
      const chosen = new Set<string>()
      const other = note('Outra resposta…')
      const options = q.options.map((o) =>
        h(
          'button',
          {
            class: 'q-option',
            type: 'button',
            'aria-pressed': 'false',
            onclick: () => {
              const on = chosen.has(o.label)
              if (!q.multiSelect) {
                chosen.clear()
                other.value = ''
              }
              if (q.multiSelect && on) chosen.delete(o.label)
              else chosen.add(o.label)
              paint()
            },
          },
          h('div', { class: 'q-label' }, inSight(o.label)),
          o.description ? h('div', { class: 'q-desc' }, inSight(o.description)) : null,
        ),
      )
      const paint = () =>
        options.forEach((b, i) => {
          const on = chosen.has(q.options[i].label)
          b.classList.toggle('on', on)
          b.setAttribute('aria-pressed', String(on))
        })
      other.addEventListener('input', () => {
        if (!other.value || q.multiSelect) return
        chosen.clear()
        paint()
      })
      answers.push({ question: q.question, chosen, other })
      return h('div', { class: 'q' }, q.header ? h('span', { class: 'chip' }, q.header) : null, h('div', { class: 'far-ask-title' }, inSight(q.question)), h('div', { class: 'q-options' }, ...options), other)
    })
    const submit = () => {
      const out: Record<string, string> = {}
      for (const q of answers) {
        const all = [...q.chosen, q.other.value.trim()].filter(Boolean)
        if (!all.length) return a.toast('Responda todas as perguntas.', 'err')
        out[q.question] = all.join(', ')
      }
      respond({ behavior: 'allow', answers: out })
    }
    card.append(
      head('Tem uma pergunta'),
      ...notes.filter((x) => x !== null),
      ...(cut ? [cut] : blocks),
      buttons(button('btn-danger-soft', 'Não responder', null, () => respond({ behavior: 'deny', message: 'O usuário preferiu não responder.' })), h('div', { class: 'grow' }), cut ? null : button('btn-primary', 'Responder', 'send', submit)),
    )
    return card
  }

  if (r.kind === 'plan') {
    const changes = note('O que mudar no plano? (para pedir mudanças)')
    card.append(
      head('Trouxe um plano'),
      ...notes.filter((x) => x !== null),
      // As text: Markdown drops link definitions and what follows "```sh", and nothing may hide from who approves.
      h('pre', { class: 'code far-detail far-plan', tabindex: 0 }, fitLines(inSight(ask.plan || '(plano vazio)'))),
      ...(ask.detail ? [h('pre', { class: 'code far-detail' }, fitLines(inSight(ask.detail)))] : []),
      ...(cut ? [cut] : []),
      changes,
      buttons(
        button('btn-danger-soft', 'Pedir mudanças', null, () => respond({ behavior: 'deny', message: changes.value.trim() || 'Revise o plano.' })),
        h('div', { class: 'grow' }),
        cut ? null : button('btn-primary', 'Aprovar plano', 'check', () => respond({ behavior: 'allow' })),
      ),
    )
    return card
  }

  const reason = note('Diga o que ele deve fazer em vez disso (opcional)')
  const text = fitLines(inSight(ask.detail))
  const signed = ask.toolName === 'Edit' || ask.toolName === 'Write'
  card.append(
    head('Pede sua permissão'),
    h('div', { class: 'far-ask-title' }, r.title, ' ', h('span', { class: 'chip' }, ask.toolName)),
    ...notes.filter((x) => x !== null),
    h('pre', { class: `code far-detail${signed ? ' diff' : ''}`, tabindex: 0 }, ...(signed ? diffLines(text) : [text])),
    ...(ask.reason ? [h('div', { class: 'dialog-note' }, ask.reason)] : []),
    ...(cut ? [cut] : []),
    reason,
    buttons(
      button('btn-danger-soft', 'Negar', null, () => respond({ behavior: 'deny', ...(reason.value.trim() ? { message: reason.value.trim() } : {}) })),
      h('div', { class: 'grow' }),
      cut ? null : button('btn-primary', 'Permitir', 'check', () => respond({ behavior: 'allow' })),
    ),
  )
  return card
}

const LETTER = { added: 'A', modified: 'M', deleted: 'D' } as const

/** The last result: the whole text, the files it changed with a diff each, the commit and the "Recebido". `command` = may read files and commit. */
export function resultCard(r: RemoteResult, a: CardActions, may: { ack: boolean; command: boolean }): HTMLElement {
  const card = h('div', { class: `far-block${r.isError ? ' far-error' : ''}` })
  const fail = (err: unknown) => a.toast(cleanError(err), 'err')
  const text = h('div', { class: 'far-result', tabindex: 0 }, r.text.trim() ? renderMarkdown(r.text) : h('small', {}, 'Parou antes de escrever um resultado.'))
  const files = h('div', { class: 'far-files' })
  const long = r.text.length >= REMOTE_LIMITS.result
  let full: Promise<{ text: string; changes?: FarFiles }> | null = null
  const whole = () => (full ??= window.office.farCall('result', { resultId: r.id }).catch((err) => ((full = null), Promise.reject(err))))

  const showAll = button('btn-small', 'Ler tudo', 'expand', () =>
    working(
      card,
      whole().then((x) => {
        text.replaceChildren(renderMarkdown(x.text))
        text.classList.add('far-whole')
        showAll.remove()
      }),
      fail,
    ),
  )
  const count = r.changes?.count ?? 0
  const showFiles = button('btn-small', count === 1 ? '1 arquivo mudado' : `${count} arquivos mudados`, 'file', () =>
    working(
      card,
      whole().then((x) => {
        if (!x.changes) return
        files.replaceChildren(...fileRows(r.id, x.changes, fail), ...(x.changes.total > x.changes.files.length ? [h('small', {}, `…e mais ${x.changes.total - x.changes.files.length}. Veja todos em ${a.where}.`)] : []))
        if (x.changes.git && !r.changes?.committed && !r.changes?.discarded) files.append(commitRow(r, a, card, fail))
        showFiles.remove()
      }),
      fail,
    ),
  )
  const state = r.changes?.committed ? `commit ${r.changes.committed}` : r.changes?.discarded ? 'descartado' : ''
  card.append(
    h('div', { class: 'far-ask-head' }, h('b', {}, r.isError ? 'Deu problema' : 'Resultado'), h('small', {}, timeAgo(r.createdAt)), state ? h('span', { class: 'chip' }, state) : null),
    text,
    files,
    h(
      'div',
      { class: 'far-actions' },
      long && may.ack ? showAll : null,
      count && may.command ? showFiles : null,
      h('div', { class: 'grow' }),
      may.ack ? button('btn-primary btn-small', 'Recebido', 'check', () => working(card, window.office.farCall('ack', { resultId: r.id }), fail)) : null,
    ),
  )
  return card
}

function fileRows(resultId: string, c: FarFiles, fail: (err: unknown) => void): HTMLElement[] {
  return c.files.flatMap((f) => {
    let diff: HTMLElement | null = null
    const row = h(
      'button',
      {
        class: 'chg-file',
        type: 'button',
        disabled: !c.git,
        title: c.git ? 'Clique para ver o diff' : 'Pasta sem git: não há diff',
        onclick: () => {
          if (diff) {
            diff.remove()
            diff = null
            return void row.classList.remove('on')
          }
          const pre = (diff = h('pre', { class: 'code diff chg-diff' }, 'Carregando o diff…'))
          row.after(pre)
          row.classList.add('on')
          window.office
            .farCall('diff', { resultId, path: f.path })
            .then((x) => pre.replaceChildren(...diffLines(fitLines(x.text))))
            .catch((err) => {
              pre.replaceChildren(cleanError(err))
              fail(err)
            })
        },
      },
      h('span', { class: `chg-letter chg-${f.status}` }, LETTER[f.status]),
      h('span', { class: 'chg-path' }, f.path),
      c.git ? h('span', { class: 'chg-nums' }, f.binary ? 'bin' : [h('span', { class: 'chg-plus' }, `+${f.added ?? 0}`), h('span', { class: 'chg-minus' }, `−${f.removed ?? 0}`)]) : null,
    )
    return [row]
  })
}

function commitRow(r: RemoteResult, a: CardActions, card: HTMLElement, fail: (err: unknown) => void): HTMLElement {
  const message = h('input', { class: 'input chg-msg', value: commitHint(r.text), maxlength: 2_000, placeholder: 'Mensagem do commit', 'aria-label': 'Mensagem do commit' })
  message.addEventListener('keydown', (e) => e.stopPropagation())
  const commit = button('btn-small btn-primary', 'Commitar', 'check', () => {
    if (!message.value.trim()) return message.focus()
    working(
      card,
      window.office.farCall('commit', { resultId: r.id, message: message.value.trim() }).then((x) => a.toast(`Commit ${x.sha} feito em ${a.where}.`, 'ok')),
      fail,
    )
  })
  return h('div', { class: 'far-actions' }, message, commit)
}
