import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { LightManager } from './manager'
import type { LightCommand, LoginInput, SceneSaveInput } from '../src/shared'

let win: BrowserWindow | null = null
let manager: LightManager | null = null

function getManager(): LightManager {
  if (!manager) manager = new LightManager(app.getPath('userData'))
  return manager
}

function iconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.ico')
    : path.join(app.getAppPath(), 'build', 'icon.ico')
}

// The portable exe unpacks itself into a temp folder at run time. For
// "Start with Windows" we must point at the real exe file, not the temp copy.
function startupConfig(): { path: string; args: string[] } {
  if (app.isPackaged) {
    const portable = process.env.PORTABLE_EXECUTABLE_FILE
    return { path: portable && portable.length > 0 ? portable : process.execPath, args: [] }
  }
  return { path: process.execPath, args: [app.getAppPath()] }
}

function getStartWithWindows(): boolean {
  try {
    return app.getLoginItemSettings(startupConfig()).openAtLogin
  } catch {
    return false
  }
}

function setStartWithWindows(enabled: boolean): { enabled: boolean; error?: string } {
  try {
    const config = startupConfig()
    app.setLoginItemSettings({ openAtLogin: enabled, path: config.path, args: config.args })
    return { enabled: getStartWithWindows() }
  } catch {
    return { enabled: getStartWithWindows(), error: 'Could not change the start-up setting.' }
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1040,
    height: 820,
    minWidth: 760,
    minHeight: 580,
    title: 'Aidot Lights',
    icon: iconPath(),
    backgroundColor: '#f4f1ea',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(app.getAppPath(), 'dist', 'main', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
  })
  void win.loadFile(path.join(app.getAppPath(), 'dist', 'ui', 'index.html'))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(() => {
    const lights = getManager()
    lights.startWithWindowsProvider = getStartWithWindows
    lights.onChange = (status) => {
      if (win && !win.isDestroyed()) win.webContents.send('lights:update', status)
    }
    createWindow()
    void lights.restore()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    manager?.shutdown()
  })

  ipcMain.handle('app:status', () => getManager().getStatus())
  ipcMain.handle('auth:login', (_event, input: LoginInput) =>
    getManager().login(input),
  )
  ipcMain.handle('auth:logout', () => getManager().logout())
  ipcMain.handle('lights:refresh', () => getManager().refresh())
  ipcMain.handle('lights:control', (_event, id: string, command: LightCommand) =>
    getManager().control(id, command),
  )
  ipcMain.handle('scenes:apply', (_event, sceneId: string, target: 'all' | string) =>
    getManager().applyScene(sceneId, target),
  )
  ipcMain.handle('scenes:saveCustom', (_event, input: SceneSaveInput) =>
    getManager().saveCustomScene(input),
  )
  ipcMain.handle('scenes:deleteCustom', (_event, sceneId: string) =>
    getManager().deleteCustomScene(sceneId),
  )
  ipcMain.handle('settings:setStartWithWindows', (_event, enabled: boolean) =>
    setStartWithWindows(Boolean(enabled)),
  )
}
