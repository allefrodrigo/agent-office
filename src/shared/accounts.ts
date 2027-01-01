import { projectFor } from './projects'
import type { Account, Settings } from './types'

/** The login in ~/.claude, the one `claude` uses in a terminal. */
export const MAIN_ACCOUNT = 'main'
/** Its name when it is the first account, and when another one took its place. */
export const MAIN_NAME = 'Principal'
export const TERMINAL_NAME = 'Conta do terminal'
export const ACCOUNT_COLORS = ['#e0894a', '#4a8fe0', '#5cbf7a', '#c46ad8', '#e0c24a', '#e05a6a']

/** Where agents run when nobody picked another account: the first default one, else the first of the list. */
export function leadAccount(settings: Pick<Settings, 'accounts' | 'defaultAccounts'>): string {
  const known = (id: string) => settings.accounts.some((a) => a.id === id)
  return settings.defaultAccounts.find(known) ?? settings.accounts[0]?.id ?? MAIN_ACCOUNT
}

/**
 * Accounts an agent may run on: the ones picked by hand, else its project floor's,
 * else the default ones, else the lead account. Ids of removed accounts are skipped.
 */
export function accountPool(settings: Pick<Settings, 'accounts' | 'projects' | 'defaultAccounts'>, cwd: string | undefined, picked?: string[]): string[] {
  for (const ids of [picked, projectFor(settings.projects, cwd)?.accounts, settings.defaultAccounts]) {
    const known = (ids ?? []).filter((id) => settings.accounts.some((a) => a.id === id))
    if (known.length) return known
  }
  return [leadAccount(settings)]
}

/**
 * `id` becomes the lead account. Floors with accounts of their own keep them. A default rotation
 * it is part of goes on, with it first; any other default gives way, or the choice would do nothing.
 */
export function withLeadAccount<S extends Pick<Settings, 'accounts' | 'defaultAccounts'>>(settings: S, id: string): S {
  const lead = settings.accounts.find((a) => a.id === id)
  if (!lead) return settings
  const rest = settings.accounts
    .filter((a) => a.id !== id)
    // "Principal" would now name the wrong one.
    .map((a): Account => (a.id === MAIN_ACCOUNT && a.name === MAIN_NAME ? { ...a, name: TERMINAL_NAME } : a))
  const rotates = settings.defaultAccounts.length > 1 && settings.defaultAccounts.includes(id)
  return { ...settings, accounts: [lead, ...rest], defaultAccounts: rotates ? [id, ...settings.defaultAccounts.filter((x) => x !== id)] : [] }
}

/** `id` leaves the list and every pool. Throws on the last account: somebody has to run the agents. */
export function withoutAccount<S extends Pick<Settings, 'accounts' | 'projects' | 'defaultAccounts'>>(settings: S, id: string): S {
  const accounts = settings.accounts.filter((a) => a.id !== id)
  if (!accounts.length) throw new Error('Esta é a única conta. Adicione outra antes de remover.')
  const drop = (ids?: string[]) => ids?.filter((x) => x !== id)
  return {
    ...settings,
    accounts,
    defaultAccounts: drop(settings.defaultAccounts) ?? [],
    projects: settings.projects.map((p) => ({ ...p, accounts: drop(p.accounts) })),
  }
}
