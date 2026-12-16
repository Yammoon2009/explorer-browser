import path from 'path'
import { app, nativeTheme, webContents } from 'electron'
import { DEFAULT_SETTINGS, type DataKind, type Settings } from '../shared/types'
import { JsonStore } from './store'
import { isInternalUrl } from './urls'

let store: JsonStore<Settings> | null = null

function settingsStore(): JsonStore<Settings> {
  if (!store) {
    store = new JsonStore<Settings>(path.join(app.getPath('userData'), 'settings.json'), { ...DEFAULT_SETTINGS })
    store.data.adblockLists = { ...DEFAULT_SETTINGS.adblockLists, ...store.data.adblockLists }
    nativeTheme.themeSource = store.data.theme
  }
  return store
}

export const getSettings = (): Settings => settingsStore().data

export function updateSettings(patch: Partial<Settings>): Settings {
  const s = settingsStore()
  const next: Settings = { ...s.data, ...patch }
  if (patch.adblockLists) next.adblockLists = { ...s.data.adblockLists, ...patch.adblockLists }
  if (patch.theme && !['system', 'light', 'dark'].includes(patch.theme)) next.theme = s.data.theme
  s.data = next
  s.save()
  nativeTheme.themeSource = next.theme
  broadcast('settings')
  return next
}

/** Tell every open UI page (browser chrome and internal pages) that some data changed. */
export function broadcast(kind: DataKind): void {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue
    if (isInternalUrl(wc.getURL())) wc.send('data-changed', kind)
  }
}
