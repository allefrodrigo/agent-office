import type { Account } from '@shared/types'

// The script that logs an account in, opened in a terminal window (Accounts.login). Pure: only text.

const DONE = 'Pronto. Pode fechar esta janela e voltar ao Agent Office.'

/** A name the user typed, down to what no shell reads as a command. */
export function plainName(name: string): string {
  return name.replace(/[^\p{L}\p{N} ._@-]/gu, '').trim() || 'Conta'
}

/** macOS: a .command file, which Terminal opens without the Automation permission. */
export function macLoginScript(claude: string, account: Account): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  const env = account.configDir ? `CLAUDE_CONFIG_DIR=${q(account.configDir)} ` : ''
  return [
    '#!/bin/zsh -l',
    `echo ${q(`Agent Office: entrando na conta "${account.name}"`)}`,
    `${env}${q(claude)} auth login --claudeai`,
    `echo; echo ${q(DONE)}`,
    '',
  ].join('\n')
}

/**
 * Windows: a .cmd file. Inside quotes only % is special to cmd (a path cannot hold "), and a
 * line break would start another command, so a path with either of those last two is refused.
 */
export function winLoginScript(claude: string, account: Account): string {
  const q = (s: string) => {
    if (/["\r\n]/.test(s)) throw new Error('O caminho da conta tem um caractere que o Windows não aceita.')
    return s.replace(/%/g, '%%')
  }
  return [
    '@echo off',
    'chcp 65001 >nul',
    'title Agent Office - entrar no Claude',
    `set "CLAUDE_CONFIG_DIR=${q(account.configDir ?? '')}"`,
    `echo Agent Office: entrando na conta ${plainName(account.name)}`,
    'echo O navegador vai abrir. Escolha a conta e autorize.',
    'echo.',
    `"${q(claude)}" auth login --claudeai`,
    `if errorlevel 1 (echo O login nao terminou. Feche esta janela e clique em Entrar de novo.) else (echo ${DONE})`,
    'pause >nul',
    '',
  ].join('\r\n')
}
