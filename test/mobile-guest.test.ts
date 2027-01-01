import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { app } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { builtFiles } from '../src/main/mobile/files'
import { folderView } from '../src/main/mobile/folders'
import { Guest, safeName } from '../src/main/mobile/guest'
import { phonePage, tapChannels } from '../src/main/mobile/tap'
import type { ToPhone } from '../src/shared/mobile'

const shown = vi.hoisted(() => ({ box: vi.fn(), open: vi.fn(), save: vi.fn(), error: vi.fn(), copied: vi.fn() }))
vi.mock('electron', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  dialog: { showMessageBox: shown.box, showOpenDialog: shown.open, showSaveDialog: shown.save, showErrorBox: shown.error },
  clipboard: { writeText: shown.copied },
}))
const { askingPhone, copyText, errorBox, messageBox, openPaths, savePath } = await import('../src/main/native')

const dir = (name = 'celular-') => mkdtempSync(join(tmpdir(), name))
type Ask = Extract<ToPhone, { t: 'ask' }>

beforeEach(() => {
  for (const f of Object.values(shown)) f.mockReset()
  shown.box.mockResolvedValue({ response: 7, checkboxChecked: false })
  shown.open.mockResolvedValue({ canceled: false, filePaths: ['/do/computador'] })
  shown.save.mockResolvedValue({ canceled: false, filePath: '/do/computador.md' })
})

function phone() {
  const said: ToPhone[] = []
  const guest = new Guest({ say: (m) => said.push(m), floors: () => [{ name: 'Térreo', cwd: tmpdir() }] })
  const ask = async (): Promise<Ask> => vi.waitFor(() => {
    const a = said.filter((m): m is Ask => m.t === 'ask').at(-1)
    if (!a) throw new Error('nenhuma pergunta ainda')
    return a
  })
  return { guest, said, ask }
}

describe('janelas nativas: a pergunta vai para quem clicou', () => {
  const box = { message: 'Apagar?', buttons: ['Apagar', 'Cancelar'], cancelId: 1 }

  it('sem celular no meio, é a janela do computador', async () => {
    expect(await messageBox(null, box)).toMatchObject({ response: 7 })
    expect(await openPaths(null, { properties: ['openDirectory'] })).toEqual(['/do/computador'])
    expect(await savePath(null, {})).toBe('/do/computador.md')
    copyText('oi')
    errorBox('a', 'b')
    expect(shown.copied).toHaveBeenCalledWith('oi')
    expect(shown.error).toHaveBeenCalledWith('a', 'b')
  })

  it('numa chamada do celular, a pergunta aparece nele e nada abre no computador', async () => {
    const p = phone()
    const call = askingPhone(p.guest.errand(), () => messageBox(null, box))
    const { id, ask } = await p.ask()
    expect(ask).toMatchObject({ kind: 'box', message: 'Apagar?', buttons: ['Apagar', 'Cancelar'], cancelId: 1 })
    p.guest.answer(id, { response: 0, checked: true })
    expect(await call).toEqual({ response: 0, checkboxChecked: true })
    expect(shown.box).not.toHaveBeenCalled()
  })

  it('resposta estranha, ou celular que some, vale "cancelar"', async () => {
    for (const v of [null, {}, { response: 9 }, { response: -1 }, { response: 0.5 }, { response: '0' }, 'sim']) {
      const p = phone()
      const call = askingPhone(p.guest.errand(), () => messageBox(null, box))
      p.guest.answer((await p.ask()).id, v)
      expect((await call).response, JSON.stringify(v)).toBe(1)
    }
    const p = phone()
    const call = askingPhone(p.guest.errand(), () => messageBox(null, box))
    await p.ask()
    p.guest.close()
    expect((await call).response).toBe(1)
    // Depois de sair, nem pergunta.
    expect((await askingPhone(p.guest.errand(), () => messageBox(null, box))).response).toBe(1)
  })

  it('a pergunta que passa para o computador some do celular e vale "cancelar"', async () => {
    const p = phone()
    const over = new AbortController()
    const call = askingPhone(p.guest.errand(), () => messageBox(null, { ...box, signal: over.signal }))
    const { id } = await p.ask()
    over.abort()
    expect((await call).response).toBe(1)
    expect(p.said.at(-1)).toEqual({ t: 'over', id })
    // Respondida antes: não há o que fechar.
    const q = phone()
    const late = new AbortController()
    const other = askingPhone(q.guest.errand(), () => messageBox(null, { ...box, signal: late.signal }))
    q.guest.answer((await q.ask()).id, { response: 0 })
    expect((await other).response).toBe(0)
    late.abort()
    expect(q.said.map((m) => m.t)).toEqual(['ask'])
  })

  it('o que a chamada deixa rodando pergunta no computador', async () => {
    const p = phone()
    let later: Promise<unknown> | undefined
    await askingPhone(p.guest.errand(), () => {
      later = new Promise((r) => setTimeout(r, 20)).then(() => messageBox(null, box))
    })
    expect(await later).toMatchObject({ response: 7 })
    expect(p.said).toEqual([])
  })

  it('duas chamadas ao mesmo tempo não trocam as perguntas', async () => {
    const [a, b] = [phone(), phone()]
    const ra = askingPhone(a.guest.errand(), () => messageBox(null, { ...box, message: 'A' }))
    const rb = askingPhone(b.guest.errand(), () => messageBox(null, { ...box, message: 'B' }))
    expect([(await a.ask()).ask, (await b.ask()).ask]).toMatchObject([{ message: 'A' }, { message: 'B' }])
    b.guest.answer((await b.ask()).id, { response: 0 })
    a.guest.close()
    expect([(await ra).response, (await rb).response]).toEqual([1, 0])
  })
})

describe('arquivos que vão e vêm', () => {
  it('"salvar como": o celular baixa uma vez, e o caminho do computador não sai', async () => {
    const p = phone()
    const e = p.guest.errand()
    const path = await askingPhone(e, async () => {
      const to = (await savePath(null, { defaultPath: '/Users/alguem/Documentos/conversa.md' }))!
      writeFileSync(to, '# oi')
      return to
    })
    expect(e.done(path)).toBe('conversa.md')
    const get = p.said.find((m) => m.t === 'get')!
    expect(get).toMatchObject({ name: 'conversa.md' })
    expect(JSON.stringify(p.said)).not.toContain(tmpdir())
    const gift = p.guest.take((get as { token: string }).token)
    expect(readFileSync(gift!.path, 'utf8')).toBe('# oi')
    expect(p.guest.take((get as { token: string }).token)).toBeUndefined()
    p.guest.close()
    expect(existsSync(gift!.path)).toBe(false)
  })

  it('a chamada falhou: nada para baixar e nada fica no disco', () => {
    const p = phone()
    const e = p.guest.errand()
    const to = e.save({ defaultPath: 'x.csv' })
    writeFileSync(to, 'a')
    e.done(undefined, true)
    expect([p.said, existsSync(to)]).toEqual([[], false])
  })

  it('escolher arquivo: só os tipos pedidos, sem passar por cima de outro', async () => {
    const p = phone()
    const e = p.guest.errand()
    const call = askingPhone(e, () => openPaths(null, { title: 'CSV', filters: [{ name: 'CSV', extensions: ['csv'] }] }))
    const { id } = await p.ask()
    expect(p.guest.wantsFiles(id)).toBe(true)
    expect(p.guest.receive(id, 'virus.app')).toBeNull()
    expect(p.guest.receive('outra', 'a.csv')).toBeNull()
    const to = p.guest.receive(id, '../../etc/clientes.csv')!
    expect(to.endsWith('/clientes.csv') || to.endsWith('\\clientes.csv')).toBe(true)
    writeFileSync(to, 'nome\nAna')
    p.guest.received(id, to)
    // Um seletor de um arquivo só não recebe dois.
    expect(p.guest.receive(id, 'outro.csv')).toBeNull()
    p.guest.answer(id, true)
    expect(await call).toEqual([to])
    e.done(null)
    expect(existsSync(to)).toBe(false)
    p.guest.close()
  })

  it('mídia do estúdio fica em Documentos; desistir apaga o que chegou', async () => {
    const docs = dir()
    app.setPath('documents', docs)
    const p = phone()
    const pick = () => askingPhone(p.guest.errand(), () => openPaths(null, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Imagens', extensions: ['png', 'jpg'] }] }))
    const first = pick()
    let { id } = await p.ask()
    const names = ['foto.png', 'foto.png'].map((n) => {
      const to = p.guest.receive(id, n)!
      writeFileSync(to, n)
      p.guest.received(id, to)
      return to
    })
    expect(names.map((n) => n.slice(docs.length + 1).replaceAll('\\', '/'))).toEqual(['Agent Office/Do celular/foto.png', 'Agent Office/Do celular/foto 2.png'])
    p.guest.answer(id, true)
    expect(await first).toEqual(names)

    p.said.length = 0
    const second = pick()
    ;({ id } = await p.ask())
    const to = p.guest.receive(id, 'nova.png')!
    writeFileSync(to, 'x')
    p.guest.received(id, to)
    p.guest.answer(id, null)
    expect(await second).toEqual([])
    expect([existsSync(to), existsSync(names[0])]).toEqual([false, true])
  })

  it('nomes do celular viram nomes seguros', () => {
    for (const [raw, want] of [
      ['foto.png', 'foto.png'],
      ['../../.ssh/authorized_keys', 'authorized_keys'],
      ['C:\\Windows\\a.csv', 'a.csv'],
      ['.env', 'env'],
      ['..', 'arquivo'],
      ['', 'arquivo'],
      ['a\u0000b\u202egnp.csv', 'abgnp.csv'],
      ['CON.csv', '_CON.csv'],
      ['a:b|c?.png', 'abc.png'],
    ]) expect(safeName(raw), JSON.stringify(raw)).toBe(want)
    expect(safeName(`${'a'.repeat(300)}.png`)).toHaveLength(84)
  })
})

describe('pastas do computador no celular', () => {
  it('mostra só pastas visíveis, em ordem, com a de cima', async () => {
    const d = dir()
    for (const n of ['b10', 'b2', '.git', 'Ação']) mkdirSync(join(d, n))
    writeFileSync(join(d, 'segredo.txt'), 'x')
    if (process.platform !== 'win32') symlinkSync(join(d, 'b2'), join(d, 'atalho'))
    const v = await folderView(d)
    expect(v.folders.map((f) => f.name)).toEqual(['Ação', ...(process.platform !== 'win32' ? ['atalho'] : []), 'b2', 'b10'])
    expect(v.parent).toBeTruthy()
    expect(JSON.stringify(v)).not.toContain('segredo')
  })

  it('recusa caminho relativo e de rede', async () => {
    for (const p of ['', 'src', '..', '\\\\servidor\\pasta', '//servidor/pasta']) await expect(folderView(p), p).rejects.toThrow(/não é deste computador/)
    await expect(folderView(join(homedir(), 'nao-existe-mesmo'))).rejects.toThrow(/Não consegui abrir/)
  })
})

describe('tapChannels', () => {
  it('o celular usa o mesmo handler da janela, sem ninguém como remetente', async () => {
    const handle = vi.fn()
    const on = vi.fn()
    const ipc = { handle, on } as unknown as Parameters<typeof tapChannels>[0]
    const ch = tapChannels(ipc)
    const seen: unknown[] = []
    ipc.handle('office:send', (e, ...a) => (seen.push((e as { sender: unknown }).sender, a), 'ok'))
    ipc.handle('outro:canal', () => 'não')
    ipc.on('office:farWatch', (e, id) => void seen.push(id, phonePage(e)))
    expect(ch.call('send', ['a1', 'oi'], 'aba-1')).toBe('ok')
    ch.send('farWatch', ['x'], 'aba-1')
    ch.send('nada', [], 'aba-1')
    expect(seen).toEqual([null, ['a1', 'oi'], 'x', 'aba-1'])
    expect(phonePage({ sender: {} })).toBeNull()
    expect(() => ch.call('canal', [], 'aba-1')).toThrow(/ainda está abrindo/)
    // A janela continua ligada no Electron de verdade.
    expect([handle.mock.calls.length, on.mock.calls.length]).toEqual([2, 1])
  })
})

describe('arquivos da página', () => {
  it('entrega só o que o build fez, comprimido, e nada de fora', async () => {
    const root = dir()
    const out = join(root, 'renderer')
    mkdirSync(join(out, 'assets'), { recursive: true })
    writeFileSync(join(root, 'segredo.json'), '{}')
    writeFileSync(join(root, 'renderer-outro.js'), 'x')
    writeFileSync(join(out, 'mobile.html'), '<p>oi</p>'.repeat(300))
    writeFileSync(join(out, 'assets', 'a-123.js'), 'let a = 1\n'.repeat(300))
    writeFileSync(join(out, 'assets', 'm.png'), Buffer.alloc(5_000))
    writeFileSync(join(out, 'notas.txt'), 'x')
    const files = builtFiles(out)
    const html = (await files('/mobile.html'))!
    expect(html).toMatchObject({ type: 'text/html; charset=utf-8', encoding: 'br', forever: false })
    expect(brotliDecompressSync(html.body).toString()).toBe('<p>oi</p>'.repeat(300))
    expect(await files('/assets/a-123.js')).toMatchObject({ encoding: 'br', forever: true })
    const png = (await files('/assets/m.png'))!
    expect([png.encoding, png.body.length]).toEqual([undefined, 5_000])
    for (const bad of ['/../segredo.json', '/..%2fsegredo.json', '/%2e%2e/segredo.json', '/assets/../../segredo.json', '/..\\segredo.json', '/../renderer-outro.js', '/notas.txt', '/nada.js', '/%zz', '/a%00.js', '/']) expect(await files(bad), bad).toBeNull()
  })
})
