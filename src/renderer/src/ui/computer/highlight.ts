/**
 * Small syntax colors for the agent's editor: comments, strings, numbers, keywords, names being
 * called. No grammar, only what helps the eye; the text itself always comes through whole.
 */

export type TokenKind = 'com' | 'str' | 'num' | 'key' | 'fn' | 'tag' | 'prop'
/** Plain text when the kind is null. */
export type Token = [kind: TokenKind | null, text: string]

type Family = 'c' | 'hash' | 'markup' | 'plain'
/** What a line starts inside of. */
type State = '' | 'block' | 'template' | 'triple' | 'comment'

const FAMILY: Record<string, Family> = {}
for (const e of 'ts tsx js jsx mjs cjs json jsonc css scss less java kt swift go rs c h cc cpp hpp cs php dart sql prisma graphql'.split(' ')) FAMILY[e] = 'c'
for (const e of 'py rb sh bash zsh yml yaml toml ini conf env dockerfile makefile gitignore r pl ex exs'.split(' ')) FAMILY[e] = 'hash'
for (const e of 'html htm xml svg vue svelte astro'.split(' ')) FAMILY[e] = 'markup'

const KEYWORDS = new Set(
  (
    'abstract as async await break case catch class const continue debugger declare default def del delete do elif else enum export extends extern fi final finally fn for from func function ' +
    'get global go if impl implements import in instanceof interface is keyof lambda let match mod mut namespace new nil none not of or override package pass private protected pub public raise ' +
    'readonly return satisfies select self set static struct super switch then this throw trait try type typeof union unless until use using var void when where while with yield ' +
    'true false null undefined True False None and esac done create table insert update into values join left right inner on order by group having limit'
  ).split(' '),
)

export function familyOf(name: string): Family {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? ''
  const ext = base.includes('.') ? base.split('.').pop()! : base
  if (base.startsWith('.env')) return 'hash'
  return FAMILY[ext] ?? 'plain'
}

const C = /(\/\/.*$)|(\/\*)|(`)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)[a-z%]*\b|#[\da-f]{3,8}\b)|([A-Za-z_$][\w$]*)/gi
const HASH = /((?:^|\s)#.*$)|("""|''')|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_][\w-]*)/gi
const MARKUP = /(<!--)|(<\/?[A-Za-z][\w:.-]*|\/?>)|("[^"]*"?|'[^']*'?)|([A-Za-z_:@][\w:.-]*)(?==)/g

/** The end of what the line started inside of: [text of that state, the rest, still inside?]. */
function leave(line: string, state: State): [string, string, boolean] {
  const end = state === 'block' ? '*/' : state === 'comment' ? '-->' : state === 'template' ? '`' : '"""'
  let i = line.indexOf(end)
  if (state === 'triple' && i < 0) i = line.indexOf("'''")
  while (state === 'template' && i > 0 && line[i - 1] === '\\') i = line.indexOf(end, i + 1)
  return i < 0 ? [line, '', true] : [line.slice(0, i + end.length), line.slice(i + end.length), false]
}

function tokenizeLine(line: string, family: Family, from: State): { tokens: Token[]; state: State } {
  const tokens: Token[] = []
  let state = from
  let rest = line
  for (;;) {
    if (state) {
      const [inside, after, still] = leave(rest, state)
      if (inside) tokens.push([state === 'block' || state === 'comment' ? 'com' : 'str', inside])
      if (still) return { tokens, state }
      rest = after
    }
    // it may open something and carry on inside it, on this same line
    const next = scan(rest, family, tokens)
    if (!next) return { tokens, state: '' }
    state = next.state
    rest = next.rest
  }
}

/** Adds the tokens of `text`; stops where a block, a template or a comment opens. */
function scan(text: string, family: Family, tokens: Token[]): { state: State; rest: string } | null {
  if (family === 'plain') {
    if (text) tokens.push([null, text])
    return null
  }
  const re = new RegExp(family === 'c' ? C : family === 'hash' ? HASH : MARKUP)
  let at = 0
  const push = (kind: TokenKind | null, s: string) => s && tokens.push([kind, s])
  for (let m = re.exec(text); m; m = re.exec(text)) {
    push(null, text.slice(at, m.index))
    at = m.index + m[0].length
    const open = (kind: TokenKind, state: State) => {
      push(kind, m[0])
      return { state, rest: text.slice(at) }
    }
    if (family === 'markup') {
      if (m[1]) return open('com', 'comment')
      push(m[2] ? 'tag' : m[3] ? 'str' : 'prop', m[0])
      continue
    }
    if (family === 'hash') {
      if (m[2]) return open('str', 'triple')
      if (m[1]) push('com', m[0])
      else if (m[3]) push('str', m[0])
      else if (m[4]) push('num', m[0])
      else push(wordKind(m[0], text, at), m[0])
      continue
    }
    if (m[2]) return open('com', 'block')
    if (m[3]) return open('str', 'template')
    if (m[1]) push('com', m[0])
    // "name": in JSON is a key, not a text
    else if (m[4]) push(/^\s*:/.test(text.slice(at)) && m[0][0] === '"' ? 'prop' : 'str', m[0])
    else if (m[5]) push('num', m[0])
    else push(wordKind(m[0], text, at), m[0])
  }
  push(null, text.slice(at))
  return null
}

function wordKind(word: string, text: string, end: number): TokenKind | null {
  if (KEYWORDS.has(word)) return 'key'
  const after = text.slice(end, end + 2)
  if (after[0] === '(') return 'fn'
  if (/^\s?:/.test(after)) return 'prop'
  return null
}

/** Lines longer than this are cut on screen (minified bundles). */
const MAX_LINE = 2000

export function highlight(text: string, name: string): Token[][] {
  const family = familyOf(name)
  let state: State = ''
  return text.split('\n').map((raw) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.length > MAX_LINE) return [[null, line.slice(0, MAX_LINE) + ' …']]
    const r = tokenizeLine(line, family, state)
    state = r.state
    return r.tokens
  })
}
