import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { broadcast, getSettings } from './data'
import type { UpdateStatus } from '../shared/types'

/**
 * Updates from GitHub Releases (electron-updater). Only the installed (NSIS) build can update itself.
 * Nothing touches the network until the browser is unlocked, and nothing is checked automatically unless the
 * user turned on "download updates automatically". Updates install when the app is next closed, or on demand.
 */
const RELEASES_URL = 'https://github.com/Yammoon2009/explorer-browser/releases'
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000
const FIRST_CHECK_MS = 30 * 1000

let status: UpdateStatus = { state: 'idle', currentVersion: app.getVersion(), releasesUrl: RELEASES_URL }
let wired = false
let firstTimer: NodeJS.Timeout | null = null
let interval: NodeJS.Timeout | null = null

function set(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch }
  broadcast('updater')
}

function unsupportedReason(): 'dev' | 'portable' | null {
  if (process.env['PORTABLE_EXECUTABLE_DIR']) return 'portable'
  if (!app.isPackaged && !autoUpdater.forceDevUpdateConfig) return 'dev'
  return null
}

const auto = (): boolean => getSettings().autoUpdate === true

function wire(): void {
  if (wired) return
  wired = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false

  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: undefined }))
  autoUpdater.on('update-not-available', () => set({ state: 'none', version: undefined }))
  autoUpdater.on('update-available', (info) => {
    set({ state: 'available', version: info.version, percent: undefined })
    if (auto()) void download()
  })
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version, percent: 100 }))
  autoUpdater.on('error', (err) => set({ state: 'error', error: String(err?.message ?? err).split('\n')[0].slice(0, 200) }))
}

export function getStatus(): UpdateStatus {
  const reason = unsupportedReason()
  return reason ? { ...status, state: 'unsupported', reason } : status
}

export async function check(): Promise<void> {
  if (unsupportedReason()) return broadcast('updater')
  wire()
  if (status.state === 'checking' || status.state === 'downloading' || status.state === 'ready') return
  try {
    await autoUpdater.checkForUpdates()
  } catch {
    /* reported through the 'error' event */
  }
}

export async function download(): Promise<void> {
  if (unsupportedReason() || status.state !== 'available') return
  try {
    await autoUpdater.downloadUpdate()
  } catch {
    /* reported through the 'error' event */
  }
}

export function install(): void {
  if (unsupportedReason() || status.state !== 'ready') return
  // silent: no installer wizard (it keeps the existing per-user install); then relaunch the new version
  autoUpdater.quitAndInstall(true, true)
}

/** (Re)starts or stops the background schedule according to the setting. Call after unlock and when it changes. */
export function apply(): void {
  if (firstTimer) clearTimeout(firstTimer)
  if (interval) clearInterval(interval)
  firstTimer = interval = null
  if (unsupportedReason() || !auto()) return
  wire()
  firstTimer = setTimeout(() => void check(), FIRST_CHECK_MS)
  interval = setInterval(() => void check(), CHECK_EVERY_MS)
}
