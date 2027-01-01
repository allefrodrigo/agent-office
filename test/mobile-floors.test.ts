import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings, ProjectFloor } from '../src/shared/types'

// What a paired computer sees is chosen in front of this one: a folder changed from a phone takes the
// floor out of there, by any of the three ways a phone can change it (ADR 0027).

type Handler = (e: unknown, ...a: unknown[]) => unknown
const h = vi.hoisted(() => ({ handlers: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(), file: '', shown: [] as { message: string }[], steps: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => '', relaunch: () => h.steps.push('reinicia'), exit: () => undefined, isPackaged: false },
  ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
  powerMonitor: { on: () => undefined },
  shell: {},
  clipboard: {},
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [h.file] }),
    showMessageBox: async (o: { message: string }) => (h.shown.push(o), { response: 0, checkboxChecked: false }),
  },
}))

const { registerSettingsIpc } = await import('../src/main/ipc/settings')
const { setupData } = await import('../src/main/data')

const dir = () => mkdtempSync(join(tmpdir(), 'andares-'))
const phone = { sender: null, page: 'aba-1' }
const here = { sender: {} }
const call = (channel: string, e: unknown, ...a: unknown[]) => h.handlers.get(`office:${channel}`)!(e, ...a)

beforeEach(() => {
  h.handlers.clear()
  h.shown = []
  h.steps = []
})

describe('mudar a pasta de um andar', () => {
  const [before, after] = [dir(), dir()]
  const project = { id: 'loja', name: 'Loja', cwd: before } as ProjectFloor
  const desk = () => {
    const store = { settings: { projects: [project], templates: [] } as unknown as Settings }
    // The new folder is not in place yet when the floor leaves.
    const moved = vi.fn((was: ProjectFloor[], now: ProjectFloor[]) => (expect(store.settings.projects[0].cwd).toBe(before), was[0].cwd === now[0].cwd ? [] : [now[0].name]))
    registerSettingsIpc({ win: () => null, store, manager: { relocate: () => undefined }, board: {}, bridge: {}, broadcast: () => undefined, rereadSquads: () => [], remote: { moved } } as never)
    return { store, moved }
  }

  it('pelo celular, o andar sai dos computadores pareados e o celular fica sabendo', async () => {
    const { store, moved } = desk()
    await call('saveSettings', phone, { projects: [{ ...project, cwd: after }] })
    expect(moved).toHaveBeenCalledOnce()
    expect(store.settings.projects[0].cwd).toBe(after)
    expect(h.shown.map((b) => b.message)).toEqual(['Loja: andar escondido dos computadores pareados'])
  })

  it('no computador, quem muda é quem escolhe: nada sai', async () => {
    const { store, moved } = desk()
    await call('saveSettings', here, { projects: [{ ...project, cwd: after }] })
    expect([moved.mock.calls.length, h.shown.length, store.settings.projects[0].cwd]).toEqual([0, 0, after])
  })
})

describe('importar dados', () => {
  const data = () => {
    h.file = join(dir(), 'dados.json')
    writeFileSync(h.file, JSON.stringify({ format: 'agent-office-dados', version: 1, exportedAt: 1, files: { 'office.json': { settings: { projects: [{ id: 'loja', name: 'Loja', cwd: '/' }, { id: 7 }] } } } }))
    const moved = vi.fn(() => void h.steps.push('esconde'))
    setupData({ dataDir: dir(), win: () => null, broadcast: () => undefined, flush: () => undefined, stopAll: () => void h.steps.push('para'), lock: () => undefined, moved })
    return moved
  }

  it('pelo celular, confere os andares antes de trocar os arquivos', async () => {
    const moved = data()
    expect(await call('importData', phone)).toBe(true)
    expect(moved).toHaveBeenCalledWith([{ id: 'loja', name: 'Loja', cwd: '/' }])
    expect(h.steps).toEqual(['esconde', 'para', 'reinicia'])
  })

  it('no computador, não', async () => {
    const moved = data()
    expect(await call('importData', here)).toBe(true)
    expect(moved).not.toHaveBeenCalled()
  })
})
