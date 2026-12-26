import { ipcMain } from 'electron'
import { GithubDesk } from '../github'
import { machineView, quitOpenApp } from '../machine'
import { githubSlugSchema, parse, pathSchema } from '../validate'
import { id, type IpcContext } from './context'

/** "Liberar RAM", "Liberar CPU" and the GitHub window. */
export function registerMachineIpc(ctx: IpcContext): void {
  const { manager, store } = ctx
  const working = () => manager.list().filter((a) => a.source === 'office' && manager.isBusy(a.id))
  ipcMain.handle('office:machineView', () => machineView(manager.sleepable(), working()))
  ipcMain.handle('office:sleepAgent', (_e, raw: unknown) => manager.sleep(id(raw)))
  ipcMain.handle('office:quitOpenApp', (_e, raw: unknown) => quitOpenApp(parse(pathSchema, raw, 'App inválido.')))

  const github = new GithubDesk({ projects: () => store.settings.projects, folders: () => manager.list().map((a) => a.cwd).filter(Boolean) })
  ipcMain.handle('office:githubRepos', () => github.repos())
  ipcMain.handle('office:githubView', (_e, slug: unknown, fresh: unknown) => github.view(parse(githubSlugSchema, slug, 'Repositório inválido.'), fresh === true))
}
