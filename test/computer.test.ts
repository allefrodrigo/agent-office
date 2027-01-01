import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appOf, fileKind, frontMatterAsCode, hostOf, isSecretPath, linksIn, linksOf, mediaPathsIn, touchedFiles, underRoot } from '@shared/computer'
import type { ComputerItem } from '@shared/types'
import { ComputerFeeds } from '../src/main/computer/feed'
import { allowed, changeDiff, listChanges, listDir, listMedia, readComputerFile } from '../src/main/computer/files'
import { localPath } from '../src/main/fs-safe'
import { clipOutput, hunksOf, MAX_ITEMS, TranscriptParser } from '../src/main/computer/parse'

const SESSION = '11111111-2222-4333-8444-555555555555'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let n = 0
const use = (id: string, name: string, input: unknown, extra = {}) =>
  JSON.stringify({ type: 'assistant', uuid: `a${n++}`, timestamp: '2026-12-28T12:00:00.000Z', cwd: '/w/loja', message: { content: [{ type: 'tool_use', id, name, input }] }, ...extra })
const result = (id: string, content: unknown, extra: Record<string, unknown> = {}, isError = false) =>
  JSON.stringify({ type: 'user', uuid: `u${n++}`, timestamp: '2026-12-28T12:00:01.000Z', cwd: '/w/loja', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...extra })
const parsed = (...lines: string[]) => {
  const p = new TranscriptParser()
  for (const l of lines) p.line(l, 0, l.length)
  return [...p.items.values()]
}

describe('textos e caminhos do computador do agente', () => {
  it('acha links sem a pontuação da frase', () => {
    expect(linksIn('Veja https://a.com/x. E (https://b.com/y_(z)), `http://localhost:5173/`; de novo https://a.com/x')).toEqual(['https://a.com/x', 'https://b.com/y_(z)', 'http://localhost:5173/'])
    expect(linksIn('ftp://a.com javascript:alert(1) https://')).toEqual([])
    expect(hostOf('https://www.github.com/a/b')).toBe('github.com')
  })

  it('acha imagens e vídeos citados num comando ou na saída', () => {
    expect(mediaPathsIn('salvo em out/shot-1.png, "/tmp/com espaço/a.webp" e https://x.com/logo.png')).toEqual(['/tmp/com espaço/a.webp', 'out/shot-1.png'])
    expect(mediaPathsIn('rm *.png ${DIR}/a.png')).toEqual([])
    // A unidade do Windows faz parte do caminho.
    expect(mediaPathsIn('salvo em C:\\shots\\a.png, foto:b.png e file:///tmp/c.png')).toEqual(['C:\\shots\\a.png', 'b.png', '///tmp/c.png'])
  })

  it('cobre arquivos de senha, menos os de exemplo', () => {
    for (const p of ['/a/.env', '/a/.env.local', '/a/server.pem', '/a/id_rsa', '/a/credentials.json', '/u/.ssh/config']) expect(isSecretPath(p), p).toBe(true)
    for (const p of ['/a/.env.example', '/a/env.ts', '/a/secrets-view.ts', '/a/keyboard.ts']) expect(isSecretPath(p), p).toBe(false)
  })

  it('sabe o tipo pelo nome e o caminho dentro da pasta', () => {
    expect(['a.PNG', 'a.mp4', 'a.md', 'a.ts', 'a.pdf', 'Makefile'].map(fileKind)).toEqual(['image', 'video', 'markdown', 'text', 'binary', 'text'])
    expect(underRoot('/w/loja/', '/w/loja/src/a.ts')).toBe('src/a.ts')
    expect(underRoot('/w/loja', '/w/loja-velha/a.ts')).toBeNull()
  })
})

describe('leitura da transcrição', () => {
  it('junta o comando com a saída e tira as cores do terminal', () => {
    const [it0] = parsed(use('t1', 'Bash', { command: 'npm test', description: 'Roda os testes' }), result('t1', '\u001b[32m42 passaram\u001b[0m'))
    expect(it0).toMatchObject({ kind: 'command', command: 'npm test', note: 'Roda os testes', output: '42 passaram', done: true })
    expect(parsed(use('t1', 'Bash', { command: 'sleep 9' }))[0].done).toBe(false)
  })

  it('dá as linhas mudadas de uma edição pelo patch da CLI', () => {
    const structuredPatch = [{ oldStart: 10, oldLines: 4, newStart: 10, newLines: 5, lines: [' a', '-b', '+B', '+B2', ' c', '+d'] }]
    expect(hunksOf(structuredPatch)).toEqual([
      { line: 11, removed: ['b'], added: ['B', 'B2'] },
      { line: 14, removed: [], added: ['d'] },
    ])
    const [edit] = parsed(use('e1', 'Edit', { file_path: 'src/a.ts', old_string: 'b', new_string: 'B' }), result('e1', 'ok', { toolUseResult: { structuredPatch } }))
    expect(edit).toMatchObject({ kind: 'write', path: resolve('/w/loja/src/a.ts'), done: true })
    expect(edit.kind === 'write' && edit.hunks[0].line).toBe(11)
  })

  it('separa páginas, buscas, leituras e o resto pela janela em que acontecem', () => {
    const items = parsed(
      use('p', 'WebFetch', { url: 'https://a.com', prompt: 'x' }),
      use('m', 'mcp__playwright__browser_navigate', { url: 'http://localhost:5173' }),
      use('s', 'WebSearch', { query: 'three.js' }),
      result('s', 'Links: …', { toolUseResult: { results: [{ content: [{ title: 'Three', url: 'https://threejs.org' }, { title: 'ruim', url: 'javascript:1' }] }] } }),
      use('r', 'Read', { file_path: '/w/loja/foto.png' }),
      use('g', 'Grep', { pattern: 'useEffect' }),
      use('k', 'mcp__office__tickets_list', {}),
    )
    expect(items.map(appOf)).toEqual(['browser', 'browser', 'browser', 'images', 'terminal', 'terminal'])
    expect(linksOf(items).map((l) => [l.url, l.from])).toEqual([
      ['https://a.com', 'page'],
      ['http://localhost:5173', 'page'],
      ['https://threejs.org', 'search'],
    ])
  })

  it('ignora ajudantes, linhas quebradas e o que não é mensagem', () => {
    expect(parsed('{"type":"assistant"', '{"type":"attachment","x":1}', use('x', 'Bash', { command: 'ls' }, { isSidechain: true }), result('nunca', 'oi'))).toEqual([])
  })

  it('guarda só os últimos itens e corta saídas enormes no meio', () => {
    const lines = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => use(`t${i}`, 'Bash', { command: `echo ${i}` }))
    const items = parsed(...lines)
    expect(items).toHaveLength(MAX_ITEMS)
    expect(items[0].id).toBe('t5')
    const big = clipOutput('a'.repeat(30_000) + 'z'.repeat(30_000))
    expect(big.cut).toBe(true)
    expect(big.text.length).toBeLessThan(41_000)
    expect(big.text.endsWith('z')).toBe(true)
  })

  it('conta o arquivo como mexido se ele foi escrito alguma vez', () => {
    const base = { done: true, tool: '' }
    const items: ComputerItem[] = [
      { ...base, id: '1', t: 1, kind: 'write', path: '/a', created: false, hunks: [] },
      { ...base, id: '2', t: 3, kind: 'read', path: '/a' },
      { ...base, id: '3', t: 2, kind: 'read', path: '/b' },
      { ...base, id: '4', t: 9, kind: 'write', path: '/negado', created: false, hunks: [], isError: true },
    ]
    expect(touchedFiles(items)).toEqual([
      { path: '/a', wrote: true, t: 3 },
      { path: '/b', wrote: false, t: 2 },
    ])
  })
})

describe('a transcrição ao vivo', () => {
  it('manda só o que mudou, completa linhas partidas e devolve as imagens', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'comp-')), `${SESSION}.jsonl`)
    const feeds = new ComputerFeeds((id) => (id === SESSION ? file : null))
    const agent = { id: 'ada', sessionId: SESSION, root: '/w/loja' }
    const image = result('r1', [{ type: 'text', text: 'ação' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }])
    writeFileSync(file, `${use('t1', 'Bash', { command: 'echo ção' })}\n${use('r1', 'Read', { file_path: '/tmp/a.png' })}\n${image.slice(0, 80)}`)
    const first = await feeds.read(agent)
    expect(first).toMatchObject({ reset: true, found: true })
    expect(first.items.map((i) => i.id)).toEqual(['t1', 'r1'])

    appendFileSync(file, `${image.slice(80)}\n`)
    const second = await feeds.read(agent, first.cursor)
    expect(second.reset).toBe(false)
    expect(second.items.map((i) => i.id)).toEqual(['r1'])
    expect(await feeds.image('ada', second.items[0].images![0].key)).toBe(`data:image/png;base64,${PNG}`)
    expect(await feeds.image('ada', 'outra')).toBeNull()
    expect((await feeds.read(agent, second.cursor)).items).toEqual([])

    // a new conversation (/clear) starts the screen over
    const cleared = await feeds.read({ ...agent, sessionId: '99999999-2222-4333-8444-555555555555' }, second.cursor)
    expect(cleared).toMatchObject({ reset: true, found: false, items: [] })
  })
})

describe('os arquivos do computador', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
  const make = () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'comp-')))
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), 'um\ndois\n')
    git(root, 'init', '-q')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'x')
    writeFileSync(join(root, 'src/a.ts'), 'um\nDOIS\n')
    writeFileSync(join(root, 'novo.png'), 'x')
    return root
  }

  it('lista a pasta sem o .git e diz o que mudou', async () => {
    const root = make()
    expect((await listDir(root, undefined)).map((e) => [e.name, e.dir])).toEqual([
      ['src', true],
      ['novo.png', false],
    ])
    const changes = await listChanges({ cwd: root })
    expect(changes.map((c) => [c.name, c.status]).sort()).toEqual([
      ['a.ts', 'modified'],
      ['novo.png', 'added'],
    ])
    expect(await changeDiff({ cwd: root }, join(root, 'src/a.ts'))).toContain('+DOIS')
    expect(await changeDiff({ cwd: root }, join(root, 'src'))).toBe('')
  })

  it('só abre o que está na pasta ou o que a sessão usou', async () => {
    const root = make()
    const out = realpathSync.native(mkdtempSync(join(tmpdir(), 'fora-')))
    writeFileSync(join(out, 'segredo.txt'), 'x')
    symlinkSync(join(out, 'segredo.txt'), join(root, 'atalho.txt'))
    expect((await readComputerFile(root, 'src/a.ts', [])).text).toBe('um\nDOIS\n')
    await expect(allowed(root, join(out, 'segredo.txt'), [])).rejects.toThrow('fora da pasta')
    await expect(allowed(root, '../fora', [])).rejects.toThrow()
    await expect(allowed(root, 'atalho.txt', [])).rejects.toThrow('fora da pasta')
    await expect(allowed(root, '.git/config', [])).rejects.toThrow('git')
    const read: ComputerItem = { id: '1', t: 1, done: true, kind: 'read', path: join(out, 'segredo.txt') }
    expect((await readComputerFile(root, join(out, 'segredo.txt'), [read])).text).toBe('x')
  })

  it('não toca em caminhos de rede e reconhece binários', async () => {
    expect(localPath('\\\\servidor\\pasta\\a.png')).toBeNull()
    expect(localPath('//servidor/pasta/a.png')).toBeNull()
    expect(localPath('a.png')).toBeNull()
    const root = make()
    writeFileSync(join(root, 'dado'), Buffer.from([1, 0, 2]))
    expect((await readComputerFile(root, 'dado', [])).kind).toBe('binary')
  })

  it('junta as imagens feitas e as citadas na saída', async () => {
    const root = make()
    const out = realpathSync.native(mkdtempSync(join(tmpdir(), 'shots-')))
    writeFileSync(join(out, 'tela.png'), 'x')
    const cmd: ComputerItem = { id: '1', t: 1, done: true, kind: 'command', command: 'shot', output: `salvo em ${out}/tela.png e sumiu.png` }
    expect((await listMedia({ cwd: root }, [cmd])).map((m) => m.name).sort()).toEqual(['novo.png', 'tela.png'])
  })
})

describe('cabeçalho de configurações das notas', () => {
  it('vira um bloco de código e deixa o resto como está', () => {
    expect(frontMatterAsCode('---\nname: x\ntipo: y\n---\n\n# Oi\n')).toBe('```yaml\nname: x\ntipo: y\n```\n\n\n# Oi\n')
    expect(frontMatterAsCode('# Oi\n---\na\n---\n')).toBe('# Oi\n---\na\n---\n')
  })
})
