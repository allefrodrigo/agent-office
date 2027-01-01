import { describe, expect, it } from 'vitest'
import { familyOf, highlight } from '../src/renderer/src/ui/computer/highlight'

const plain = (lines: ReturnType<typeof highlight>) => lines.map((l) => l.map(([, s]) => s).join('')).join('\n')
const kinds = (text: string, name: string) => highlight(text, name).flat().filter(([k]) => k)

describe('cores do código na tela do agente', () => {
  it('nunca muda o texto do arquivo', () => {
    const samples: [string, string][] = [
      ['a.ts', 'const a = `x ${b} y`\n/* um\ndois */ let c = "d" // fim\nconst re = /a"b/g\n\n'],
      ['a.py', 'def f(x):\n    """doc\n    mais"""\n    return "a" # b\n'],
      ['a.html', '<!-- a\nb --><p class="x">oi</p>'],
      ['a.txt', 'nada "aqui" // é código\n'],
      ['a.json', '{"a": 1, "b": [true, null]}'],
    ]
    for (const [name, text] of samples) expect(plain(highlight(text, name))).toBe(text)
  })

  it('segue um comentário e um texto por várias linhas', () => {
    const [, second, third] = highlight('/* a\nb\nc */ const d = 1', 'x.ts')
    expect(second).toEqual([['com', 'b']])
    expect(third[0]).toEqual(['com', 'c */'])
    expect(third).toContainEqual(['key', 'const'])
  })

  it('separa chave e valor no JSON', () => {
    const k = kinds('{"nome": "Ada", "n": 3}', 'a.json')
    expect(k).toContainEqual(['prop', '"nome"'])
    expect(k).toContainEqual(['str', '"Ada"'])
    expect(k).toContainEqual(['num', '3'])
  })

  it('corta linhas enormes, de arquivos minificados', () => {
    const [line] = highlight('a'.repeat(50_000), 'a.min.js')
    expect(line).toHaveLength(1)
    expect(line[0][1].length).toBeLessThan(2100)
  })

  it('não colore o que não conhece', () => expect(familyOf('LICENSE')).toBe('plain'))
})
