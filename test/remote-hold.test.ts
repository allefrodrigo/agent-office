import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { hold } from '../src/main/remote/hold'

// The program that holds the phones' address ends with the app, however the app ends (ADR 0027).

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const dir = mkdtempSync(join(tmpdir(), 'preso-'))
const FOREVER = 'process.stdout.write(`pid ${process.pid}\\n`); setInterval(() => undefined, 1_000)'
const pidIn = (text: string) => Number(/pid (\d+)/.exec(text)?.[1])
const gone = (pid: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 8_000, interval: 50 })
const pidOf = (said: () => string) => vi.waitFor(() => (pidIn(said()) ? pidIn(said()) : Promise.reject(new Error('ainda não abriu'))), { timeout: 15_000, interval: 50 })

describe('programa preso ao app', { timeout: 30_000 }, () => {
  it('para quando pedem, e o que ele abriu para junto', async () => {
    // Como o `tailscale` do Mac: um script que chama o programa de verdade.
    const script = join(dir, 'tailscale')
    writeFileSync(script, `#!/bin/sh\n"${process.execPath}" -e '${FOREVER}'\n`, { mode: 0o755 })
    const held = process.platform === 'win32' ? hold(process.execPath, ['-e', FOREVER]) : hold(script, [])
    const pid = await pidOf(held.said)
    expect(alive(pid)).toBe(true)
    held.stop()
    await held.ended
    await gone(pid)
    held.stop()
  })

  it('o app morre sem avisar: o programa morre também', async () => {
    const module = join(dir, 'hold.mjs')
    writeFileSync(module, ts.transpileModule(readFileSync(join(__dirname, '../src/main/remote/hold.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)
    const app = join(dir, 'app.mjs')
    writeFileSync(app, `import { hold } from ${JSON.stringify(pathToFileURL(module).href)}\nconst h = hold(process.execPath, ['-e', ${JSON.stringify(FOREVER)}])\nsetInterval(() => process.stdout.write(h.said()), 50)\n`)
    const parent = spawn(process.execPath, [app], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    parent.stdout.on('data', (b: Buffer) => (out += b.toString()))
    const pid = await pidOf(() => out)
    expect(alive(pid)).toBe(true)
    parent.kill('SIGKILL')
    await gone(pid)
  })

  it('conta o que o programa disse e quando ele acabou sozinho', async () => {
    const held = hold(process.execPath, ['-e', 'console.log("oi"); console.error("erro"); process.exit(3)'])
    await held.ended
    expect(held.said()).toContain('oi')
    expect(held.said()).toContain('erro')
    await hold(join(dir, 'não-existe'), []).ended
  })
})
