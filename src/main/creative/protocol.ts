import { net, protocol } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { MEDIA_EXT } from '@shared/creative'
import { localPath } from '../fs-safe'

// office-media://f/<encoded absolute path>: the studio shows local images and videos without
// opening file:// to the page. Only media extensions are served, never folders or other files.
// WARNING: some paths come from what an agent read or wrote. A network path (\\server\share) must
// be refused before any disk call: on Windows, just looking at it sends the user's credentials there.

export const MEDIA_SCHEME = 'office-media'

/** Before app ready: the scheme streams (video seeking) and works in <img>/<video>. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }])
}

/** The media file an office-media:// address points to, on this machine's disk; null for the rest. */
export function mediaFile(url: string): string | null {
  let path: string | null
  try {
    path = localPath(decodeURIComponent(new URL(url).pathname.slice(1)))
  } catch {
    return null
  }
  return path && MEDIA_EXT.test(path) && existsSync(path) && statSync(path).isFile() ? path : null
}

export function handleMediaScheme(): void {
  protocol.handle(MEDIA_SCHEME, (req) => {
    const path = mediaFile(req.url)
    if (!path) return new Response('not found', { status: 404 })
    // Range headers pass through: <video> seeks without loading the whole file.
    return net.fetch(pathToFileURL(path).toString(), { headers: req.headers, bypassCustomProtocolHandlers: true })
  })
}
