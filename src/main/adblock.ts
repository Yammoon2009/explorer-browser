import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app, ipcMain, net, webContents, type Session } from 'electron'
import { ElectronBlocker, fetchResources } from '@ghostery/adblocker-electron'
import { FILTER_LISTS, type AdblockStatus } from '../shared/types'
import { broadcast, getSettings } from './data'
import { hostnameOf } from './urls'

const REFRESH_AFTER_MS = 3 * 24 * 3600 * 1000
const COSMETIC_PRELOAD = require.resolve('@ghostery/adblocker-electron-preload')

interface Meta {
  key: string
  updated: number
}

class AdBlockService {
  private blocker: ElectronBlocker | null = null
  private loading = false
  private error: string | null = null
  private updated: number | null = null
  private total = 0
  private perTab = new Map<number, number>()
  private onTabBlocked: ((id: number) => void) | null = null
  private ipcRegistered = false

  private dir = (): string => path.join(app.getPath('userData'), 'adblock')

  onBlocked(cb: (wcId: number) => void): void {
    this.onTabBlocked = cb
  }

  status(): AdblockStatus {
    return {
      enabled: getSettings().adblockEnabled,
      ready: this.blocker !== null,
      loading: this.loading,
      totalBlocked: this.total,
      lastUpdated: this.updated,
      error: this.error
    }
  }

  blockedFor(wcId: number): number {
    return this.perTab.get(wcId) ?? 0
  }

  resetTab(wcId: number): void {
    this.perTab.delete(wcId)
  }

  isAllowlisted(topUrl: string): boolean {
    const host = hostnameOf(topUrl)
    return !!host && getSettings().adblockAllowlist.includes(host)
  }

  private activeFor(wcId: number | undefined): boolean {
    if (!this.blocker || !getSettings().adblockEnabled) return false
    if (wcId === undefined) return true
    const wc = webContents.fromId(wcId)
    return !(wc && !wc.isDestroyed() && this.isAllowlisted(wc.getURL()))
  }

  /** Hooks request blocking and cosmetic filtering into a session (once per session). */
  attach(session: Session): void {
    this.registerIpc()
    session.registerPreloadScript({ type: 'frame', filePath: COSMETIC_PRELOAD })

    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, cb) => {
      if (details.resourceType === 'mainFrame' || !this.activeFor(details.webContentsId)) return cb({})
      this.blocker!.onBeforeRequest(details, (res) => {
        if (res.cancel || res.redirectURL) this.count(details.webContentsId)
        cb(res)
      })
    })

    session.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      if (!this.activeFor(details.webContentsId)) return cb({})
      this.blocker!.onHeadersReceived(details, cb)
    })
  }

  private count(wcId: number | undefined): void {
    this.total++
    if (wcId === undefined) return
    this.perTab.set(wcId, (this.perTab.get(wcId) ?? 0) + 1)
    this.onTabBlocked?.(wcId)
  }

  private registerIpc(): void {
    if (this.ipcRegistered) return
    this.ipcRegistered = true
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', async (event, url: string, msg?: never) => {
      if (!this.activeFor(event.sender.id)) return
      await this.blocker!.onInjectCosmeticFilters(event, url, msg)
    })
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', async (event) => {
      if (!this.activeFor(event.sender.id)) return false
      return this.blocker!.onIsMutationObserverEnabled(event)
    })
  }

  private enabledIds(): string[] {
    const lists = getSettings().adblockLists
    return FILTER_LISTS.filter((l) => lists[l.id]).map((l) => l.id)
  }

  private changed(): void {
    broadcast('adblock')
  }

  /** Load the filter engine from disk cache, then refresh from the network when stale. */
  async load(force = false): Promise<void> {
    if (this.loading) return
    const ids = this.enabledIds()
    const key = ids.join(',')
    const dir = this.dir()
    fs.mkdirSync(dir, { recursive: true })
    const metaFile = path.join(dir, 'engine.json')
    const engineFile = path.join(dir, 'engine.bin')

    let meta: Meta | null = null
    try {
      meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    } catch {
      /* no cache */
    }

    if (ids.length === 0) {
      this.blocker = null
      this.changed()
      return
    }

    if (meta && meta.key === key && !this.blocker) {
      try {
        this.blocker = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(engineFile)))
        this.updated = meta.updated
        this.changed()
      } catch {
        meta = null
      }
    }

    const stale = force || !meta || meta.key !== key || Date.now() - meta.updated > REFRESH_AFTER_MS
    if (!stale) return

    this.loading = true
    this.error = null
    this.changed()
    try {
      const texts: string[] = []
      for (const id of ids) {
        const t = await this.fetchList(id)
        if (t) texts.push(t)
      }
      if (texts.length === 0) throw new Error('Could not download any filter list')
      const engine = ElectronBlocker.parse(texts.join('\n'))
      try {
        const res = await fetchResources((u: string) => net.fetch(u))
        if (res) engine.updateResources(res, crypto.createHash('sha1').update(res).digest('hex'))
      } catch {
        /* scriptlet resources are optional */
      }
      this.blocker = engine
      this.updated = Date.now()
      fs.writeFileSync(engineFile, engine.serialize())
      fs.writeFileSync(metaFile, JSON.stringify({ key, updated: this.updated } satisfies Meta))
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err)
      console.error('[adblock] update failed:', this.error)
    } finally {
      this.loading = false
      this.changed()
    }
  }

  private async fetchList(id: string): Promise<string | null> {
    const def = FILTER_LISTS.find((l) => l.id === id)
    if (!def) return null
    const cache = path.join(this.dir(), `${id}.txt`)
    try {
      const res = await net.fetch(def.url, { signal: AbortSignal.timeout(45_000) })
      if (!res.ok) throw new Error(`${def.name}: HTTP ${res.status}`)
      const text = await res.text()
      fs.writeFileSync(cache, text)
      return text
    } catch (err) {
      console.warn('[adblock] download failed for', id, err instanceof Error ? err.message : err)
      try {
        return fs.readFileSync(cache, 'utf8')
      } catch {
        return null
      }
    }
  }
}

export const adblock = new AdBlockService()
