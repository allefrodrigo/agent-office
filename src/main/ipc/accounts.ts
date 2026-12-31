import { ipcMain } from 'electron'
import { MAIN_ACCOUNT, TERMINAL_NAME, withLeadAccount, withoutAccount } from '@shared/accounts'
import { mainAccount } from '../accounts'
import { accountNameSchema, cleanAccountIds, floorIdSchema, parse } from '../validate'
import { id, type IpcContext } from './context'

/** Claude accounts: add, remove, log in and the pool of each floor. */
export function registerAccountsIpc(ctx: IpcContext): void {
  const { store, usage, accounts, broadcast } = ctx
  ipcMain.handle('office:checkAccounts', () => accounts.check())
  /** Saves a changed account list and tells the window; `fresh` = there is a new login to read. */
  const save = (settings: typeof store.settings, fresh = false) => {
    store.settings = settings
    broadcast({ type: 'settings', settings })
    if (fresh) {
      void accounts.check()
      void usage.refresh()
    } else {
      broadcast({ type: 'accounts', accounts: accounts.statuses() })
      broadcast({ type: 'usage', usage: usage.current() })
    }
    return settings
  }
  ipcMain.handle('office:addAccount', (_e, name: unknown) => {
    const account = accounts.create(accountNameSchema.parse(name))
    return save({ ...store.settings, accounts: [...store.settings.accounts, account] }, true)
  })
  // ~/.claude again, after it was removed. It comes back last: the lead account does not change.
  ipcMain.handle('office:restoreMainAccount', () => {
    const s = store.settings
    if (s.accounts.some((a) => a.id === MAIN_ACCOUNT)) return s
    return save({ ...s, accounts: [...s.accounts, { ...mainAccount(), name: TERMINAL_NAME }] }, true)
  })
  ipcMain.handle('office:removeAccount', (_e, raw: unknown) => save(withoutAccount(store.settings, id(raw))))
  ipcMain.handle('office:leadAccount', (_e, raw: unknown) => save(withLeadAccount(store.settings, id(raw))))
  ipcMain.handle('office:loginAccount', (_e, raw: unknown) => accounts.login(id(raw)))
  ipcMain.handle('office:setAccountPool', (_e, rawFloor: unknown, ids: unknown) => {
    const floorId = parse(floorIdSchema, rawFloor, 'Esse andar não existe mais.')
    const s = store.settings
    const pool = cleanAccountIds(ids, s.accounts)
    if (floorId === null) store.settings = { ...s, defaultAccounts: pool }
    else if (s.projects.some((p) => p.id === floorId)) store.settings = { ...s, projects: s.projects.map((p) => (p.id === floorId ? { ...p, accounts: pool.length ? pool : undefined } : p)) }
    else throw new Error('Esse andar não existe mais.')
    broadcast({ type: 'settings', settings: store.settings })
    return store.settings
  })
}
