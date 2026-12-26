import { ipcMain } from 'electron'
import { GithubDesk } from '../github'
import { memoryView, quitOpenApp } from '../memory'
import { githubSlugSchema, parse, pathSchema } from '../validate'
import { id, type IpcContext } from './context'

/** "Liberar RAM" and the GitHub window. */
export function registerMachineIpc(ctx: IpcContext): void {
  const { manager, store } = ctx
  ipcMain.handle('office:memoryView', () => memoryView(manager.sleepable()))
  ipcMain.handle('office:sleepAgent', (_e, raw: unknown) => manager.sleep(id(raw)))
  ipcMain.handle('office:quitOpenApp', (_e, raw: unknown) => quitOpenApp(parse(pathSchema, raw, 'App inválido.')))

  const github = new GithubDesk({ projects: () => store.settings.projects, folders: () => manager.list().map((a) => a.cwd).filter(Boolean) })
  ipcMain.handle('office:githubRepos', () => github.repos())
  ipcMain.handle('office:githubView', (_e, slug: unknown, fresh: unknown) => github.view(parse(githubSlugSchema, slug, 'Repositório inválido.'), fresh === true))
}
