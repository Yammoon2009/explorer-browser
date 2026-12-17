import path from 'path'
import { app, BrowserWindow, Menu, nativeTheme, session } from 'electron'
import { adblock } from './adblock'
import { getSettings } from './data'
import { registerIpc } from './ipc'
import { pinStatus } from './pin'
import * as updater from './updater'
import { activeContexts, lastUsedProfileId } from './profiles'
import { flushAllStores } from './store'
import { internalBase, internalUrl } from './urls'
import { controllers, openBrowserWindow, themeColors } from './window'

// Present ourselves as plain Chromium so sites don't treat us as an embedded app.
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|explorer)\/\S+/gi, '')
// Keep the original data folder so existing profiles, PIN and vault survive the rename.
// (dev/test builds may point EXPLORER_USER_DATA at a scratch folder; a packaged build ignores it)
const scratch = !app.isPackaged ? process.env['EXPLORER_USER_DATA'] : undefined
app.setPath('userData', scratch || path.join(app.getPath('appData'), 'Explorer'))
app.setAppUserModelId('com.explorer.app')

let lockWindow: BrowserWindow | null = null
let unlocked = false

function startupUrls(argv: string[]): string[] {
  return argv.slice(app.isPackaged ? 1 : 2).filter((a) => /^https?:\/\//i.test(a))
}

function showLockWindow(): void {
  const c = themeColors()
  lockWindow = new BrowserWindow({
    width: 400,
    height: 640,
    resizable: false,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    frame: false,
    show: false,
    center: true,
    backgroundColor: c.page,
    title: 'Photos',
    icon: path.join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      additionalArguments: [`--internal-base=${internalBase}`],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged
    }
  })
  lockWindow.once('ready-to-show', () => lockWindow?.show())
  lockWindow.on('closed', () => {
    lockWindow = null
    if (!unlocked) app.quit()
  })
  lockWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  lockWindow.webContents.on('will-navigate', (e) => e.preventDefault())
  void lockWindow.loadURL(internalUrl('lock'))
}

function unlock(): void {
  if (unlocked) return
  unlocked = true
  updater.apply()
  // open the browser first so closing the lock window never leaves the app with zero windows
  openBrowserWindow({ profileId: lastUsedProfileId(), startup: true, urls: startupUrls(process.argv) })
  const lw = lockWindow
  lockWindow = null
  lw?.destroy()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    if (!unlocked) {
      if (lockWindow) {
        if (lockWindow.isMinimized()) lockWindow.restore()
        lockWindow.focus()
      }
      return
    }
    const urls = startupUrls(argv)
    const existing = [...controllers][0]
    if (existing && urls.length) {
      urls.forEach((u) => existing.createTab(u))
      existing.focus()
    } else if (existing) existing.focus()
    else openBrowserWindow({ profileId: lastUsedProfileId(), urls })
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    getSettings() // applies the saved theme before any window exists

    registerIpc({ lockWindow: () => lockWindow, isUnlocked: () => unlocked, onUnlock: unlock })

    // Chrome-level UI pages never need network access outside our own bundle.
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))

    nativeTheme.on('updated', () => controllers.forEach((c) => c.applyTheme()))
    app.on('browser-window-created', (_e, win) => win.removeMenu())

    const pin = pinStatus()
    if (!pin.enabled && !pin.needsSetup) unlock()
    else showLockWindow()
    // Filter lists load in the background; browsing works immediately.
    void adblock.load()
    adblock.onBlocked((wcId) => {
      for (const c of controllers) if (c.owns(wcId)) c.scheduleState()
    })
  })

  app.on('window-all-closed', () => {
    if (unlocked) app.quit()
  })

  app.on('before-quit', () => {
    for (const c of controllers) c.saveSession()
    for (const ctx of activeContexts()) {
      ctx.bookmarks.flush()
      ctx.history.flush()
      ctx.downloads.flush()
    }
    flushAllStores()
  })
}
