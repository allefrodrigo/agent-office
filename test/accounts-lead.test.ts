import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountPool, leadAccount, withLeadAccount, withoutAccount } from '@shared/accounts'
import { accountCommand } from '@shared/commands'
import type { Account, Settings } from '@shared/types'
import { macLoginScript, plainName, winLoginScript } from '../src/main/account-login'
import { dropBroken, dropOrgLinks, linkOnWindows, refreshCopies } from '../src/main/accounts'

const main: Account = { id: 'main', name: 'Principal', provider: 'claude', color: '#e0894a' }
const dev: Account = { id: 'dev', name: 'Dev', provider: 'claude', color: '#5cbf7a', configDir: '/home/x/.claude-dev' }
const extra: Account = { ...dev, id: 'extra', name: 'Extra' }
const base = (patch: Partial<Settings> = {}) => ({ accounts: [main, dev], defaultAccounts: [], projects: [], ...patch }) as unknown as Settings

describe('conta principal', () => {
  it('sem conta escolhida, vale a primeira da lista', () => {
    expect(accountPool(base(), undefined)).toEqual(['main'])
    expect(accountPool(base({ accounts: [dev, main] }), undefined)).toEqual(['dev'])
  })

  it('trocar põe a conta na frente e o nome "Principal" não fica na outra', () => {
    const s = withLeadAccount(base({ defaultAccounts: ['main'] }), 'dev')
    expect(s.accounts.map((a) => [a.id, a.name])).toEqual([
      ['dev', 'Dev'],
      ['main', 'Conta do terminal'],
    ])
    expect(accountPool(s, undefined)).toEqual(['dev'])
  })

  it('não mexe no nome que a pessoa deu', () => {
    expect(withLeadAccount(base({ accounts: [{ ...main, name: 'Casa' }, dev] }), 'dev').accounts[1].name).toBe('Casa')
  })

  it('é a que os agentes usam de fato: a conta padrão vence a ordem da lista', () => {
    expect(leadAccount(base())).toBe('main')
    expect(leadAccount(base({ defaultAccounts: ['dev'] }))).toBe('dev')
    expect(leadAccount(base({ defaultAccounts: ['removida', 'dev'] }))).toBe('dev')
    for (const defaults of [[], ['main'], ['main', 'dev'], ['extra']]) {
      expect(leadAccount(withLeadAccount(base({ accounts: [main, dev, extra], defaultAccounts: defaults }), 'dev'))).toBe('dev')
    }
  })

  it('mantém o revezamento de que ela faz parte e troca o de que não faz', () => {
    const three = { accounts: [main, dev, extra] }
    expect(withLeadAccount(base({ ...three, defaultAccounts: ['main', 'dev'] }), 'dev').defaultAccounts).toEqual(['dev', 'main'])
    expect(accountPool(withLeadAccount(base({ ...three, defaultAccounts: ['main', 'dev'] }), 'extra'), undefined)).toEqual(['extra'])
  })

  it('conta que não existe não muda nada', () => {
    const s = base()
    expect(withLeadAccount(s, 'sumiu')).toBe(s)
  })
})

describe('remover conta', () => {
  it('a do terminal sai como qualquer outra, também dos andares', () => {
    const s = withoutAccount(base({ defaultAccounts: ['main', 'dev'], projects: [{ id: 'p', name: 'P', cwd: '/p', accounts: ['main'] }] }), 'main')
    expect(s.accounts).toEqual([dev])
    expect(s.defaultAccounts).toEqual(['dev'])
    expect(s.projects[0].accounts).toEqual([])
    expect(accountPool(s, '/p')).toEqual(['dev'])
  })

  it('a última fica', () => {
    expect(() => withoutAccount(base({ accounts: [dev] }), 'dev')).toThrow('única conta')
  })
})

describe('script de login', () => {
  const claude = 'C:\\Users\\Zé & Cia\\.local\\bin\\claude.exe'

  it('no Windows, aponta a pasta da conta e chama o claude entre aspas', () => {
    const lines = winLoginScript(claude, { ...dev, configDir: 'C:\\Users\\100% Zé\\.claude-dev' }).split('\r\n')
    expect(lines).toContain('set "CLAUDE_CONFIG_DIR=C:\\Users\\100%% Zé\\.claude-dev"')
    expect(lines).toContain(`"${claude}" auth login --claudeai`)
  })

  it('no Windows, a conta do terminal limpa a pasta que veio do app', () => {
    expect(winLoginScript(claude, main)).toContain('set "CLAUDE_CONFIG_DIR="\r\n')
  })

  it('o nome da conta nunca vira comando', () => {
    const script = winLoginScript(claude, { ...dev, name: 'x & calc.exe | del "%USERPROFILE%" > a\r\ncalc' })
    expect(script).toContain('entrando na conta x  calc.exe  del USERPROFILE  acalc\r\n')
    expect(script.match(/calc/g)).toHaveLength(2)
    expect(plainName('&|<>^%"')).toBe('Conta')
  })

  it('recusa um caminho com aspas ou quebra de linha', () => {
    for (const bad of ['C:\\a" & calc & "', 'C:\\a\r\ncalc']) expect(() => winLoginScript(claude, { ...dev, configDir: bad })).toThrow()
  })

  it('no Mac, aspas no caminho e no nome continuam texto', () => {
    const script = macLoginScript('/usr/local/bin/claude', { ...dev, name: "D'Ávila $(id)", configDir: "/home/d'x/.claude-dev" })
    expect(script).toContain(`CLAUDE_CONFIG_DIR='/home/d'\\''x/.claude-dev' '/usr/local/bin/claude' auth login`)
    expect(script).toContain(`"D'\\''Ávila $(id)"'`)
  })

  it('o comando copiado fala a língua do terminal de cada sistema', () => {
    expect(accountCommand('darwin', "/home/d'x")).toBe(`CLAUDE_CONFIG_DIR='/home/d'\\''x' claude`)
    expect(accountCommand('win32', "C:\\Zé d'x")).toBe(`$env:CLAUDE_CONFIG_DIR = 'C:\\Zé d''x'; claude`)
    expect(accountCommand('win32', undefined)).toBe('claude')
  })
})

describe('links da conta no Windows', () => {
  let dir = ''
  const at = (n: string) => join(dir, n)
  const denied = (() => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
  }) as typeof symlinkSync

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ao-links-'))
    writeFileSync(at('settings.json'), '{"theme":"dark"}')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('sem direito a link de arquivo, copia as configurações e pula o resto', () => {
    mkdirSync(at('conta'))
    linkOnWindows(dir, at('conta'), 'settings.json', denied)
    expect(readFileSync(at('conta/settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    writeFileSync(at('history.jsonl'), '')
    expect(() => linkOnWindows(dir, at('conta'), 'history.jsonl', denied)).toThrow('EPERM')
    expect(existsSync(at('conta/history.jsonl'))).toBe(false)
  })

  it('uma regra nova na conta do terminal chega à cópia, mesmo que a cópia tenha mudado', () => {
    mkdirSync(at('conta'))
    linkOnWindows(dir, at('conta'), 'settings.json', denied)
    writeFileSync(at('conta/settings.json'), 'mudou na conta')
    refreshCopies(dir, at('conta'))
    expect(readFileSync(at('conta/settings.json'), 'utf8')).toBe('mudou na conta')

    const denies = '{"permissions":{"deny":["Bash(rm:*)"]}}'
    writeFileSync(at('settings.json'), denies)
    refreshCopies(dir, at('conta'))
    expect(readFileSync(at('conta/settings.json'), 'utf8')).toBe(denies)
    expect(readFileSync(at('conta/settings.json.agent-office.bak'), 'utf8')).toBe('mudou na conta')
  })

  it('não toca num arquivo que a conta fez sozinha', () => {
    mkdirSync(at('conta'))
    writeFileSync(at('conta/settings.json'), 'meu')
    refreshCopies(dir, at('conta'))
    expect(readFileSync(at('conta/settings.json'), 'utf8')).toBe('meu')
  })

  it('as regras da organização de uma conta não ficam ligadas em outra', () => {
    mkdirSync(at('conta'))
    writeFileSync(at('remote-settings.json'), 'da organização A')
    symlinkSync(at('remote-settings.json'), at('conta/remote-settings.json'))
    symlinkSync(at('sumiu'), at('conta/policy-limits.json.stamp.json'))
    writeFileSync(at('conta/policy-limits.json'), 'da própria conta')
    symlinkSync(at('settings.json'), at('conta/settings.json'))
    dropOrgLinks(at('conta'))
    expect(readdirSync(at('conta')).sort()).toEqual(['policy-limits.json', 'settings.json'])
    expect(readFileSync(at('remote-settings.json'), 'utf8')).toBe('da organização A')
  })

  it('tira só o atalho que não abre', () => {
    symlinkSync(at('nada'), at('quebrado'))
    symlinkSync(at('settings.json'), at('bom'))
    writeFileSync(at('proprio'), 'meu')
    for (const n of ['quebrado', 'bom', 'proprio', 'nunca-existiu']) dropBroken(at(n))
    expect(() => lstatSync(at('quebrado'))).toThrow()
    expect(readFileSync(at('bom'), 'utf8')).toBe('{"theme":"dark"}')
    expect(readFileSync(at('proprio'), 'utf8')).toBe('meu')
  })

  it('pasta vira junction', () => {
    mkdirSync(at('skills'))
    const calls: unknown[] = []
    linkOnWindows(dir, at('conta'), 'skills', ((...a: unknown[]) => calls.push(a[2])) as unknown as typeof symlinkSync)
    expect(calls).toEqual(['junction'])
  })
})
