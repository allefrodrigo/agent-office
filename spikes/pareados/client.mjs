// Spike S-1: mede o caminho até o eco. node client.mjs <host> <porta> [segundos parado=0]
import { WebSocket } from 'ws'

const [host, port, idle = '0'] = process.argv.slice(2)
const url = `ws://${host}:${port}/`
const open = (opts = {}) =>
  new Promise((resolve, reject) => {
    const t0 = performance.now()
    const ws = new WebSocket(url, { handshakeTimeout: 8000, maxPayload: 25 * 1024 * 1024, ...opts })
    ws.once('message', (d) => resolve({ ws, ms: performance.now() - t0, hello: JSON.parse(d) }))
    ws.once('error', reject)
  })
const echo = (ws, data) =>
  new Promise((resolve, reject) => {
    const t0 = performance.now()
    ws.once('message', (d) => (d.length === data.length ? resolve(performance.now() - t0) : reject(new Error('eco com tamanho errado'))))
    ws.send(data)
  })
const stats = (a) => {
  const s = [...a].sort((x, y) => x - y)
  const at = (p) => Number(s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1))
  return { p50: at(0.5), p95: at(0.95), max: at(1) }
}

const out = { url: `${port}`, node: process.version }
const { ws, ms, hello } = await open()
out.connectMs = Number(ms.toFixed(1))
out.hello = hello
const many = async (n, size) => {
  const a = []
  for (let i = 0; i < n; i++) a.push(await echo(ws, Buffer.alloc(size, 1)))
  return stats(a)
}
out.echo700B = await many(200, 700)
out.echo64KB = await many(30, 64 * 1024)
const big = await echo(ws, Buffer.alloc(5 * 1024 * 1024, 1))
out.echo5MB = { ms: Math.round(big), mbPerSecondEachWay: Number((10 / (big / 1000)).toFixed(1)) }
out.origin = await open({ headers: { Origin: 'https://exemplo.com' } }).then(
  () => 'ACEITOU (errado)',
  (e) => e.message,
)
if (Number(idle)) {
  // Conexão parada: só ping/pong a cada 15 s, como no protocolo da spec.
  const until = Date.now() + Number(idle) * 1000
  const pongs = []
  let closed = null
  ws.on('close', (code) => (closed = { code, at: new Date().toISOString() }))
  let misses = 0
  while (Date.now() < until && !closed) {
    const t0 = performance.now()
    const ok = await new Promise((r) => {
      const to = setTimeout(() => r(false), 10_000)
      ws.once('pong', () => (clearTimeout(to), r(true)))
      ws.ping()
    })
    ok ? pongs.push(performance.now() - t0) : misses++
    await new Promise((r) => setTimeout(r, 15_000))
  }
  out.idle = { seconds: Number(idle), pings: pongs.length, misses, closed, ...stats(pongs) }
  out.afterIdle700B = closed ? null : await many(20, 700)
}
ws.close()
console.log(JSON.stringify(out, null, 1))
setTimeout(() => process.exit(0), 200)
