import { contextBridge, ipcRenderer } from 'electron'
import type {
  AidotApi,
  AppStatus,
  LightCommand,
  LoginInput,
  SceneSaveInput,
} from '../src/shared'

const api: AidotApi = {
  getStatus: () => ipcRenderer.invoke('app:status'),
  login: (input: LoginInput) => ipcRenderer.invoke('auth:login', input),
  logout: () => ipcRenderer.invoke('auth:logout'),
  refresh: () => ipcRenderer.invoke('lights:refresh'),
  control: (id: string, command: LightCommand) =>
    ipcRenderer.invoke('lights:control', id, command),
  applyScene: (sceneId: string, target: 'all' | string) =>
    ipcRenderer.invoke('scenes:apply', sceneId, target),
  saveCustomScene: (input: SceneSaveInput) =>
    ipcRenderer.invoke('scenes:saveCustom', input),
  deleteCustomScene: (sceneId: string) =>
    ipcRenderer.invoke('scenes:deleteCustom', sceneId),
  setStartWithWindows: (enabled: boolean) =>
    ipcRenderer.invoke('settings:setStartWithWindows', enabled),
  onUpdate: (callback: (status: AppStatus) => void) => {
    const listener = (_event: unknown, status: AppStatus) => callback(status)
    ipcRenderer.on('lights:update', listener)
    return () => ipcRenderer.removeListener('lights:update', listener)
  },
}

contextBridge.exposeInMainWorld('aidot', api)
