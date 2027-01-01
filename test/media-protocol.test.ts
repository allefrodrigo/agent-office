import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ net: {}, protocol: {} }))
vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>()
  return { ...real, existsSync: vi.fn(real.existsSync), statSync: vi.fn(real.statSync) }
})

import { mediaFile } from '../src/main/creative/protocol'
import { mediaUrl } from '../src/shared/creative'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'office-media-'))
  writeFileSync(join(dir, 'foto 1.png'), 'x')
  writeFileSync(join(dir, 'senha.txt'), 'x')
  mkdirSync(join(dir, 'pasta.png'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('office-media://', () => {
  it('serves a media file of this machine', () => {
    expect(mediaFile(mediaUrl(join(dir, 'foto 1.png')) + '?v=3')).toBe(join(dir, 'foto 1.png'))
  })

  it('refuses other files, folders, relative paths and broken addresses', () => {
    for (const p of [join(dir, 'senha.txt'), join(dir, 'pasta.png'), join(dir, 'nao-existe.png'), 'foto 1.png']) expect(mediaFile(mediaUrl(p))).toBeNull()
    expect(mediaFile('office-media://f/%E0%A4%A')).toBeNull()
  })

  it('refuses a network path without touching the disk (it would send the Windows login there)', () => {
    vi.mocked(fs.existsSync).mockClear()
    vi.mocked(fs.statSync).mockClear()
    for (const p of ['\\\\servidor\\pasta\\a.png', '//servidor/pasta/a.png', '\\\\?\\UNC\\servidor\\pasta\\a.png']) expect(mediaFile(mediaUrl(p))).toBeNull()
    expect(fs.existsSync).not.toHaveBeenCalled()
    expect(fs.statSync).not.toHaveBeenCalled()
  })
})
