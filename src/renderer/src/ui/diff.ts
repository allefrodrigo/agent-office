import { h } from './dom'

/** A unified diff as colored lines. Every line goes in as text, never as HTML. */
export function diffLines(text: string): HTMLElement[] {
  return text.split('\n').map((l) => {
    const cls = /^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(l)
      ? 'diff-file'
      : l.startsWith('@@')
        ? 'diff-hunk'
        : l.startsWith('+')
          ? 'diff-add'
          : l.startsWith('-')
            ? 'diff-del'
            : 'diff-ctx'
    return h('div', { class: cls }, l || ' ')
  })
}

/** First line of the report, without markdown, as a commit subject. */
export function commitHint(text: string): string {
  const line = text
    .split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim())
    .find(Boolean)
  const s = (line ?? 'Mudanças do agente').replace(/\s+/g, ' ')
  return s.length > 72 ? `${s.slice(0, 71).replace(/\s+\S*$/, '')}…` : s
}
