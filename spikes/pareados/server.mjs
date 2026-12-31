// Spike S-1: eco por WebSocket em 127.0.0.1, para ser publicado com `tailscale serve --tcp`.
// node server.mjs [porta=47611] [minutos=45]. Só devolve o que recebe e se desliga sozinho.
import { createServer as tcp } from 'node:net'
import { createServer as http } from 'node:http'
import { WebSocketServer } from 'ws'

const port = Number(process.argv[2] ?? 47611)
const minutes = Number(process.argv[3] ?? 45)
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }))
const SIG = Buffer.from('0d0a0d0a000d0a515549540a', 'hex')

/** Cabeçalho PROXY v1 ou v2 no começo da conexão: { from, size }; null = não tem; undefined = falta chegar mais. */
function proxyHeader(b) {
  if (b.subarray(0, 12).equals(SIG)) {
    if (b.length < 16) return undefined
    const size = 16 + b.readUInt16BE(14)
    if (b.length < size) return undefined
    const v4 = b[13] >> 4 === 1
    const from = v4 ? [...b.subarray(16, 20)].join('.') : b.subarray(16, 32).toString('hex')
    return { from, port: b.readUInt16BE(v4 ? 24 : 48), size, version: 2 }
  }
  if (b.subarray(0, 6).toString() === 'PROXY ') {
    const end = b.indexOf('\r\n')
    if (end < 0) return b.length > 107 ? null : undefined
    const [, , from, , p] = b.subarray(0, end).toString().split(' ')
    return { from, port: Number(p), size: end + 2, version: 1 }
  }
  return null
}

const web = http((_req, res) => res.writeHead(404).end())
const wss = new WebSocketServer({ noServer: true, maxPayload: 25 * 1024 * 1024 })
web.on('upgrade', (req, socket, head) => {
  if (req.headers.origin) {
    log({ ev: 'refused-origin' })
    return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const at = Date.now()
    log({ ev: 'open', from: socket.spikeFrom ?? null })
    ws.send(JSON.stringify({ hello: true, from: socket.spikeFrom ?? null, platform: process.platform }))
    ws.on('message', (d, bin) => ws.send(d, { binary: bin }))
    ws.on('error', (e) => log({ ev: 'error', message: e.message }))
    ws.on('close', (code) => log({ ev: 'close', code, seconds: Math.round((Date.now() - at) / 1000) }))
  })
})

const front = tcp((socket) => {
  let buf = Buffer.alloc(0)
  socket.on('error', () => {})
  const onData = (d) => {
    buf = Buffer.concat([buf, d])
    if (buf.length < 16) return
    const h = proxyHeader(buf)
    if (h === undefined) return
    socket.off('data', onData)
    socket.pause()
    if (h) socket.spikeFrom = { ip: h.from, port: h.port, proxy: h.version }
    socket.unshift(h ? buf.subarray(h.size) : buf)
    web.emit('connection', socket)
    socket.resume()
  }
  socket.on('data', onData)
})
front.listen(port, '127.0.0.1', () => log({ ev: 'listening', port, minutes, node: process.version, platform: process.platform }))
setTimeout(() => (log({ ev: 'timeout' }), process.exit(0)), minutes * 60_000)
