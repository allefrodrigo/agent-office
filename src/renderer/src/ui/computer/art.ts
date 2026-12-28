import type { Look } from '@shared/types'

// Pixel art of the agent's desktop, drawn here (no image files): the wallpaper, the app icons, the
// file icons and the mouse arrow. Same hand as the office: flat colors, one light, hard pixels.

type Rect = [x: number, y: number, w: number, h: number, color: string]

const ICONS: Record<string, Rect[]> = {
  files: [
    [1, 3, 6, 3, '#c98a2b'], [1, 5, 14, 9, '#c98a2b'], [2, 4, 4, 1, '#f0b84a'], [2, 6, 12, 7, '#f7c95f'], [2, 6, 12, 1, '#ffe09a'], [2, 12, 12, 1, '#dc9f3c'],
  ],
  editor: [
    [1, 2, 14, 12, '#3b4470'], [2, 3, 12, 10, '#1e2233'], [2, 3, 12, 2, '#5a66a3'], [3, 3, 1, 1, '#ef5b5b'], [5, 3, 1, 1, '#ffcb6b'],
    [3, 6, 4, 1, '#c792ea'], [8, 6, 3, 1, '#82aaff'], [4, 8, 6, 1, '#c3e88d'], [4, 10, 3, 1, '#ffcb6b'], [8, 10, 5, 1, '#89ddff'],
  ],
  terminal: [
    [1, 2, 14, 12, '#565a72'], [2, 3, 12, 10, '#14151f'], [3, 5, 1, 1, '#3ecf8e'], [4, 6, 1, 1, '#3ecf8e'], [5, 7, 1, 1, '#3ecf8e'], [4, 8, 1, 1, '#3ecf8e'], [3, 9, 1, 1, '#3ecf8e'], [7, 9, 4, 1, '#eceaf6'],
  ],
  browser: [
    [4, 1, 8, 14, '#2c6fbf'], [2, 3, 12, 10, '#2c6fbf'], [1, 5, 14, 6, '#2c6fbf'], [4, 2, 8, 12, '#5b9cf0'], [3, 4, 10, 8, '#5b9cf0'], [2, 6, 12, 4, '#5b9cf0'],
    [4, 3, 4, 2, '#7fd6a0'], [3, 5, 4, 3, '#7fd6a0'], [5, 8, 2, 2, '#56b67c'], [9, 7, 4, 3, '#7fd6a0'], [9, 10, 2, 2, '#56b67c'], [10, 3, 1, 1, '#d6ecff'], [11, 4, 1, 1, '#d6ecff'],
  ],
  images: [
    [1, 2, 14, 12, '#f3efe6'], [2, 3, 12, 9, '#8fc7ff'], [10, 4, 2, 2, '#ffe09a'], [2, 9, 12, 3, '#4c9a6a'], [4, 7, 3, 2, '#4c9a6a'], [5, 6, 1, 1, '#4c9a6a'], [8, 8, 4, 1, '#3b7f56'], [2, 13, 12, 1, '#d6d0c1'],
  ],
  talk: [
    [1, 2, 14, 9, '#b4583a'], [2, 3, 12, 7, '#e8896a'], [3, 11, 4, 1, '#b4583a'], [3, 12, 2, 1, '#b4583a'], [4, 6, 2, 1, '#fff4ee'], [7, 6, 2, 1, '#fff4ee'], [10, 6, 2, 1, '#fff4ee'],
  ],
  folder: [
    [1, 3, 6, 3, '#3d6ea8'], [1, 5, 14, 9, '#3d6ea8'], [2, 4, 4, 1, '#6fa8e6'], [2, 6, 12, 7, '#82b6ee'], [2, 6, 12, 1, '#b4d6fa'],
  ],
  doc: [
    [3, 1, 8, 14, '#a9a6bd'], [11, 4, 2, 11, '#a9a6bd'], [4, 2, 6, 12, '#f4f2fa'], [10, 5, 2, 9, '#f4f2fa'], [10, 2, 1, 3, '#c9c6da'], [11, 3, 1, 2, '#c9c6da'],
  ],
}

/** Color of the lines on a document, by what is in it. */
const DOC_INK: Record<string, string> = { ts: '#3a78c9', tsx: '#3a78c9', js: '#c79a1c', jsx: '#c79a1c', mjs: '#c79a1c', json: '#8a7bd8', css: '#c25aa8', html: '#d2603c', md: '#4c5a78', py: '#3f8f6b', sh: '#3f8f6b', yml: '#c4574f', yaml: '#c4574f' }

function paint(rects: Rect[], size: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = 16
  c.height = 16
  c.className = 'pc-art'
  c.style.width = c.style.height = `${size}px`
  c.setAttribute('aria-hidden', 'true')
  const ctx = c.getContext('2d')!
  for (const [x, y, w, h, color] of rects) {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  return c
}

export const appIcon = (name: string, size = 48): HTMLCanvasElement => paint(ICONS[name] ?? ICONS.doc, size)

/** A sheet of paper whose lines take the color of the file's language. */
export function fileIcon(name: string, size = 32): HTMLCanvasElement {
  const ink = DOC_INK[name.split('.').pop()?.toLowerCase() ?? ''] ?? '#6f6d8a'
  return paint([...ICONS.doc, [5, 5, 4, 1, ink], [5, 7, 6, 1, ink], [5, 9, 5, 1, ink], [5, 11, 6, 1, ink]], size)
}

const ARROW = ['x', 'xx', 'xox', 'xoox', 'xooox', 'xoooox', 'xooooox', 'xoooooox', 'xooooooox', 'xoooooxxxx', 'xooxoox', 'xox xoox', 'xx  xoox', 'x    xx']

/** The mouse arrow filled with `color`, as a data: URL. */
export function arrowUrl(color: string, scale = 2): string {
  const c = document.createElement('canvas')
  c.width = 10 * scale
  c.height = ARROW.length * scale
  const ctx = c.getContext('2d')!
  ARROW.forEach((row, y) =>
    [...row].forEach((p, x) => {
      if (p === ' ') return
      ctx.fillStyle = p === 'x' ? '#14151f' : color
      ctx.fillRect(x * scale, y * scale, scale, scale)
    }),
  )
  return c.toDataURL()
}

// ---------- wallpaper ----------

const SKIES = {
  dawn: ['#3d4a7d', '#8a6c93', '#e09a86', '#ffd3a1'],
  day: ['#5d93cf', '#83b4e2', '#acd0ee', '#dcecf4'],
  dusk: ['#2d2f5e', '#71477b', '#cf6c62', '#f6ae6b'],
  night: ['#0f1230', '#181c42', '#252a58', '#363a6b'],
}
type Hour = keyof typeof SKIES

export function hourOf(d = new Date()): Hour {
  const h = d.getHours()
  return h >= 5 && h < 8 ? 'dawn' : h >= 8 && h < 17 ? 'day' : h >= 17 && h < 19 ? 'dusk' : 'night'
}

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const mix = (a: string, b: string, k: number): string => {
  const [x, y] = [rgb(a), rgb(b)]
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')
}

/**
 * A view from the office window: sky of the current hour, mountains, and hills in the agent's
 * shirt color, different for each agent (`seed`). Drawn small and scaled up by CSS.
 */
export function wallpaper(seed: string, look: Look, hour: Hour = hourOf()): HTMLCanvasElement {
  const W = 384
  const H = 216
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  c.className = 'pc-wall'
  c.setAttribute('aria-hidden', 'true')
  const ctx = c.getContext('2d')!
  let s = 7
  for (const ch of seed) s = (Math.imul(s, 31) + ch.charCodeAt(0)) >>> 0
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  const dot = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }

  // sky: bands that meet in a checkerboard
  const sky = SKIES[hour]
  const band = 42
  sky.forEach((color, i) => {
    dot(0, i * band, W, H, color)
    if (i) for (let row = 0; row < 3; row++) for (let x = row % 2; x < W; x += 2 + row * 2) dot(x, i * band - 1 - row * 2, 1, 1, color)
  })
  if (hour === 'night' || hour === 'dusk') for (let i = 0; i < (hour === 'night' ? 90 : 26); i++) dot(Math.floor(rnd() * W), Math.floor(rnd() * 100), 1, 1, i % 5 ? '#aab0e0' : '#ffffff')

  // sun or moon
  const sx = 60 + Math.floor(rnd() * 200)
  const sy = hour === 'day' ? 30 : hour === 'night' ? 36 : 92
  const disc = (r: number, color: string) => {
    for (let y = -r; y <= r; y++) {
      const half = Math.floor(Math.sqrt(r * r + r * 0.8 - y * y))
      dot(sx - half, sy + y, half * 2 + 1, 1, color)
    }
  }
  disc(11, hour === 'night' ? '#e8e6f5' : hour === 'day' ? '#fff3c4' : '#ffe0a8')
  if (hour === 'night') for (const [x, y, w] of [[-4, -3, 3], [3, 2, 4], [-2, 5, 2]]) dot(sx + x, sy + y, w, 2, '#c3c0dc')

  if (hour !== 'night') {
    for (let i = 0; i < 5; i++) {
      const x = Math.floor(rnd() * W)
      const y = 16 + Math.floor(rnd() * 58)
      const w = 22 + Math.floor(rnd() * 26)
      const light = mix(sky[Math.min(3, Math.floor(y / band) + 1)], '#ffffff', 0.45)
      dot(x, y, w, 3, light)
      dot(x + 5, y - 3, w - 14, 3, light)
      dot(x + 3, y + 3, w - 9, 1, mix(light, sky[1], 0.35))
    }
  }

  // ridges, far to near
  const dark = { dawn: 0.2, day: 0, dusk: 0.3, night: 0.62 }[hour]
  const ridge = (base: number, height: number, rough: number, color: string, lit: string) => {
    const waves = [1, 2, 4].map((k) => ({ a: height / (k + 0.4), f: (rough * k * Math.PI * 2) / W, p: rnd() * 6 }))
    let before = 0
    for (let x = 0; x < W; x++) {
      const y = Math.round(base - waves.reduce((n, w) => n + Math.abs(Math.sin(x * w.f + w.p)) * w.a, 0))
      dot(x, y, 1, H - y, color)
      // the side that faces the light
      if (y < before) dot(x, y, 1, 3, lit)
      before = y
    }
  }
  const shade = (color: string, k = 0) => mix(color, '#12142c', Math.min(0.85, dark + k))
  const far = mix(sky[2], '#4a5a86', 0.55)
  ridge(158, 40, 2.2, shade(far), shade(mix(far, '#ffffff', 0.25)))
  const mid = mix(look.shirt, '#4a5a86', 0.62)
  ridge(176, 24, 3.1, shade(mid), shade(mix(mid, '#ffffff', 0.18)))
  const near = mix(look.shirt, '#2c5a49', 0.6)
  ridge(196, 15, 1.7, shade(near, 0.12), shade(mix(near, '#ffffff', 0.16), 0.08))

  // the office on the hill, its lights on when it is dark
  const ox = 250 + Math.floor(rnd() * 80)
  const wall = shade('#d9d3c6', 0.05)
  dot(ox, 150, 34, 46, wall)
  dot(ox + 30, 150, 4, 46, shade('#b3ac9e', 0.05))
  dot(ox - 2, 147, 38, 3, shade('#d97757'))
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) dot(ox + 4 + col * 7, 155 + row * 9, 4, 5, dark > 0.25 && rnd() > 0.3 ? '#ffd98a' : shade('#7fa6c9'))
  ridge(208, 9, 2.4, shade(mix(near, '#0f2a24', 0.35), 0.15), shade(near, 0.1))
  return c
}
