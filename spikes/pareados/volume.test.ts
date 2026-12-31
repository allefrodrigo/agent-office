import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { expect, it } from 'vitest'

// Spike S-2: eventos e bytes por segundo que o gerente de agentes manda à tela,
// com os 6 agentes do modo demo e mais 2 no mesmo ritmo.
app.setPath('userData', mkdtempSync(join(tmpdir(), 'ao-volume-')))
const { Store } = await import('../../src/main/store')
const { AgentManager } = await import('../../src/main/agents')
const { startDemo } = await import('../../src/main/demo')

const SECONDS = Number(process.env.VOLUME_S ?? 45)

it('volume de eventos com 8 agentes', async () => {
  const m = new AgentManager(new Store())
  const perSecond = new Map<number, { n: number; bytes: number }>()
  const byType: Record<string, { n: number; bytes: number }> = {}
  const t0 = Date.now()
  m.on('event', (e: { type: string }) => {
    const bytes = Buffer.byteLength(JSON.stringify(e))
    const s = Math.floor((Date.now() - t0) / 1000)
    const a = perSecond.get(s) ?? { n: 0, bytes: 0 }
    perSecond.set(s, { n: a.n + 1, bytes: a.bytes + bytes })
    const t = (byType[e.type] ??= { n: 0, bytes: 0 })
    t.n++
    t.bytes += bytes
  })
  startDemo(m)
  for (const n of [6, 7]) {
    const { id } = m.terminalAgent(`demo-${n}`, `/Users/demo/${n}`)
    m.terminalPrompt(id, 'Tarefa de demonstração')
    const tick = () => {
      m.terminalUpdate(id, 'working', null, { kind: 'tool', text: 'Read {"file_path":"src/app.tsx"}', tool: 'Read' })
      m.terminalUpdate(id, 'working', 'Lendo src/app.tsx')
      setTimeout(tick, 1800 + Math.random() * 2500)
    }
    setTimeout(tick, 500 + n * 300)
  }
  await new Promise((r) => setTimeout(r, SECONDS * 1000))
  const all = [...perSecond.values()]
  const total = all.reduce((a, b) => ({ n: a.n + b.n, bytes: a.bytes + b.bytes }), { n: 0, bytes: 0 })
  const out = {
    seconds: SECONDS,
    agents: m.list().length,
    eventsPerSecond: { avg: +(total.n / SECONDS).toFixed(1), peak: Math.max(...all.map((x) => x.n)) },
    bytesPerSecond: { avg: Math.round(total.bytes / SECONDS), peak: Math.max(...all.map((x) => x.bytes)) },
    byType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, { n: v.n, avgBytes: Math.round(v.bytes / v.n) }])),
    snapshotBytes: Buffer.byteLength(JSON.stringify(m.list())),
  }
  if (process.env.VOLUME_OUT) writeFileSync(process.env.VOLUME_OUT, JSON.stringify(out, null, 1))
  expect(total.n).toBeGreaterThan(0)
})
