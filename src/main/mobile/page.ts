import { createHash } from 'node:crypto'
import { CODE_LENGTH } from '@shared/remote'

/**
 * What anyone who reaches the address gets without being a known phone: a small page that takes the
 * code, the icon and the service worker. Nothing here tells whose office it is, and no file of the
 * app goes out before the code.
 */

const COLORS = `
  :root { color-scheme: dark }
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px max(20px, env(safe-area-inset-left)); background: #12132e; color: #f2efe1; font: 16px/1.5 -apple-system, system-ui, 'Segoe UI', Roboto, sans-serif }
  main { width: min(380px, 100%); padding: 24px; border: 3px solid #e6dfc4; border-radius: 4px; background: linear-gradient(180deg, #23265a, #17183c); box-shadow: 0 0 0 3px #0b0b18, 6px 6px 0 3px rgba(5, 5, 15, .45) }
  img { display: block; width: 64px; height: 64px; margin-bottom: 16px; image-rendering: pixelated }
  h1 { margin: 0 0 8px; font-size: 21px; line-height: 1.25 }
  p { margin: 0 0 16px; color: #c9c8e0 }
  label { display: block; margin-bottom: 6px; font-weight: 600 }
  input { width: 100%; height: 52px; padding: 0 12px; border: 2px solid #565aa8; border-radius: 4px; background: #0b0b18; color: #fff; font: 600 20px/1 ui-monospace, Menlo, monospace; letter-spacing: .06em; text-transform: uppercase }
  button { width: 100%; min-height: 52px; margin-top: 12px; border: 0; border-radius: 4px; background: #e07a4f; color: #1b0f08; font-family: inherit; font-size: 17px; font-weight: 700 }
  :focus-visible { outline: 3px solid #ffd479; outline-offset: 2px }
  button:disabled { opacity: .55 }
  [role=alert] { margin: 12px 0 0; color: #ffb3b3 }
  [role=alert]:empty { display: none }
`

const PAIR_JS = `
const form = document.querySelector('form'), box = document.querySelector('input'), button = document.querySelector('button'), says = document.querySelector('[role=alert]')
const clean = (s) => s.toUpperCase().replace(/[\\s-]+/g, '')
async function enter(code) {
  button.disabled = true
  button.textContent = 'Entrando…'
  says.textContent = ''
  try {
    const r = await fetch('/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: clean(code) }) })
    if (r.ok) return location.replace('/')
    says.textContent = (await r.json().catch(() => null))?.error ?? 'Não consegui entrar. Tente de novo.'
  } catch {
    says.textContent = 'O computador não respondeu. Confira se ele está ligado e se o Tailscale está conectado aqui.'
  }
  button.disabled = false
  button.textContent = 'Entrar'
}
form.addEventListener('submit', (e) => { e.preventDefault(); void enter(box.value) })
function fromLink() {
  let code = ''
  try { code = decodeURIComponent(location.hash.slice(1)) } catch {}
  // Out of the address bar and the history before anything else.
  if (code) history.replaceState(null, '', '/')
  if (clean(code).length === ${CODE_LENGTH}) { box.value = code; void enter(code) }
}
addEventListener('hashchange', fromLink)
fromLink()
`

const sha = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`

export const PAIR_PAGE = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#12132e">
<title>Agent Office</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/mobile/icon-180.png">
<style>${COLORS}</style>
</head>
<body>
<main>
<img src="/mobile/icon-192.png" alt="">
<h1>Abrir o escritório neste celular</h1>
<p>No computador, abra Configurações → Celular → Conectar um celular. Aponte a câmera para o QR code ou digite o código que aparece abaixo dele.</p>
<form>
<label for="code">Código</label>
<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="20" placeholder="XXXX-XXXX-XXXX" required>
<button>Entrar</button>
<p role="alert"></p>
</form>
</main>
<script>${PAIR_JS}</script>
</body>
</html>
`

export const PAIR_CSP = `default-src 'none'; script-src ${sha(PAIR_JS)}; style-src ${sha(COLORS)}; img-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`

const OFFLINE_JS = `document.querySelector('button').addEventListener('click', () => location.reload())`

/** Shown by the service worker when the computer does not answer. */
const OFFLINE_PAGE = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${sha(OFFLINE_JS)}; style-src ${sha(COLORS)}"><title>Agent Office</title><style>${COLORS}</style></head><body><main><h1>O computador não respondeu</h1><p>O Agent Office precisa estar aberto nele, com o computador ligado e acordado. Aqui no celular, o Tailscale precisa estar conectado.</p><button>Tentar de novo</button></main><script>${OFFLINE_JS}</script></body></html>`

export const MANIFEST = JSON.stringify({
  id: '/',
  name: 'Agent Office',
  short_name: 'Agent Office',
  description: 'O escritório dos seus agentes, no celular.',
  lang: 'pt-BR',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'any',
  background_color: '#12132e',
  theme_color: '#12132e',
  icons: [
    { src: '/mobile/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/mobile/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/mobile/icon-mask-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
})

/** Notifications with the page closed, and a page that explains when the computer is off. It keeps no data of the office. */
export const SERVICE_WORKER = `
const OFFLINE = ${JSON.stringify(OFFLINE_PAGE)}
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return
  const off = () => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  e.respondWith(fetch(e.request).then((r) => (r.status === 502 || r.status === 504 ? off() : r), off))
})
self.addEventListener('push', (e) => {
  let n = {}
  try { n = e.data.json() } catch {}
  const { title, body, tag, ...data } = n
  e.waitUntil(self.registration.showNotification(title || 'Agent Office', { body: body || '', tag, data, icon: '/mobile/icon-192.png', badge: '/mobile/icon-192.png', renotify: !!tag }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const data = e.notification.data || {}
  e.waitUntil((async () => {
    const [page] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (page) { page.postMessage({ open: data }); return page.focus() }
    const q = new URLSearchParams(Object.entries(data).filter(([, v]) => typeof v === 'string'))
    return self.clients.openWindow('/?' + q)
  })())
})
`

/** The office itself on the phone. Only this origin, its WebSocket and the radio's player. */
export const officeCsp = (origin: string, dev = false): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self' ${origin.replace(/^http/, 'ws')}${dev ? ' ws://localhost:*' : ''}`,
    'frame-src https://www.youtube-nocookie.com',
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
