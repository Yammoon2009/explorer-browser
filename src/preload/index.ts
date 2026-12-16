import { contextBridge, ipcRenderer } from 'electron'
import type { BrowserApi } from '../shared/api'

// The main process passes the URL of our bundled UI. The API is only exposed to
// pages served from there; main re-validates the sender on every call anyway.
const prefix = '--internal-base='
const base = process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length)

function isInternal(): boolean {
  if (!base) return false
  try {
    const here = new URL(location.href)
    const b = new URL(base)
    return here.origin === b.origin && here.pathname === b.pathname
  } catch {
    return false
  }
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
}
