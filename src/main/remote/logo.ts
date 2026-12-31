/** Biggest side of a floor's logo taken from another computer. The app itself saves them at 256 px. */
export const MAX_LOGO_SIDE = 1_024

const PNG = 'data:image/png;base64,'

/**
 * A logo this computer may open. A small file can hold gigabytes of pixels, so the size is read
 * from the header first. Only PNG, which is all the app ever saves: its size sits at a fixed
 * place, while a forged JPEG can show one size here and another to the browser.
 */
export function saneLogo(url: string): boolean {
  if (!url.startsWith(PNG)) return false
  const b = Buffer.from(url.slice(PNG.length, PNG.length + 64), 'base64')
  if (b.length < 24 || b.toString('latin1', 0, 16) !== '\x89PNG\r\n\x1a\n\0\0\0\rIHDR') return false
  const [w, h] = [b.readUInt32BE(16), b.readUInt32BE(20)]
  return w > 0 && h > 0 && w <= MAX_LOGO_SIDE && h <= MAX_LOGO_SIDE
}
