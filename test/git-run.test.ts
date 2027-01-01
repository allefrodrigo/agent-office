import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { run } from '../src/main/git/run'

// More than a pipe holds, so the write is still going when the program ends.
const input = 'x'.repeat(4 * 1024 * 1024)
const node = (code: string, ok?: number[]) => run(process.execPath, ['-e', code], tmpdir(), { input, ok })

it('um programa que sai sem ler a entrada não derruba o app: vale o que ele respondeu', async () => {
  const loose: unknown[] = []
  const hear = (err: unknown) => void loose.push(err)
  process.prependListener('uncaughtException', hear)
  try {
    expect(await node('console.log("pronto")')).toBe('pronto\n')
    await expect(node('console.error("sem repositório"); process.exitCode = 3')).rejects.toThrow('sem repositório')
    await new Promise((r) => setTimeout(r, 50))
  } finally {
    process.off('uncaughtException', hear)
  }
  expect(loose).toEqual([])
})
