import { contextBridge, ipcRenderer } from 'electron'
import type { BrowserApi } from '../shared/api'
import { isSameInternalPage } from '../shared/sameInternal'
import { initWebPage } from './web'

// The main process passes the URL of our bundled UI. The API is only exposed to
// pages served from there; main re-validates the sender on every call anyway.
const prefix = '--internal-base='
const base = process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length)

function isInternal(): boolean {
  return !!base && isSameInternalPage(location.href, base)
}

if (isInternal()) {
  const api: BrowserApi = {
    invoke: ((channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)) as BrowserApi['invoke'],
    on: ((channel: string, cb: (...a: unknown[]) => void) => {
      const listener = (_e: unknown, ...a: unknown[]) => cb(...a)
      ipcRenderer.on(channel, listener)
      return () => ipcRenderer.removeListener(channel, listener)
    }) as BrowserApi['on'],
    platform: process.platform,
    page: new URL(location.href).searchParams.get('page') ?? 'newtab'
  }
  contextBridge.exposeInMainWorld('api', api)
} else if (location.protocol === 'https:' || location.protocol === 'http:') {
  // ordinary websites get the password manager (autofill, save prompts, passkeys), nothing else
  initWebPage()
}
