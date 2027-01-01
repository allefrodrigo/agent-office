import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { officeCalls } from '@shared/office-calls'
import type { OfficeAPI, OfficeEvent } from '@shared/types'

const api: OfficeAPI = {
  ...officeCalls(
    (method, ...args) => ipcRenderer.invoke(`office:${method}`, ...args) as Promise<never>,
    (method, ...args) => ipcRenderer.send(`office:${method}`, ...args),
  ),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onEvent: (cb) => {
    const listener = (_e: unknown, ev: OfficeEvent) => cb(ev)
    ipcRenderer.on('office:event', listener)
    return () => ipcRenderer.removeListener('office:event', listener)
  },
}

contextBridge.exposeInMainWorld('office', api)
