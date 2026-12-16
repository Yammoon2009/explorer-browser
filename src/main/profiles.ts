import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app, BrowserWindow, dialog, session, shell, type DownloadItem as ElectronDownload, type Session } from 'electron'
import type { Bookmark, DownloadEntry, HistoryEntry, Profile } from '../shared/types'
import { adblock } from './adblock'
import { broadcast, getSettings } from './data'
import { JsonStore } from './store'

const HISTORY_LIMIT = 10_000
const PROFILE_COLORS = ['#4f8cff', '#e5534b', '#2ea043', '#d29922', '#a371f7', '#db61a2', '#39c5cf', '#f0883e']
export const defaultProfileColor = (i: number): string => PROFILE_COLORS[i % PROFILE_COLORS.length]

const uid = (): string => crypto.randomUUID()
const profilesRoot = (): string => path.join(app.getPath('userData'), 'profiles')

// ───────────────────────────── profile registry ─────────────────────────────

interface ProfilesFile {
  profiles: Profile[]
  lastUsed: string
}

let registry: JsonStore<ProfilesFile> | null = null
function reg(): JsonStore<ProfilesFile> {
  if (!registry) {
    registry = new JsonStore<ProfilesFile>(path.join(app.getPath('userData'), 'profiles.json'), {
      profiles: [{ id: 'default', name: 'Personal', color: PROFILE_COLORS[0] }],
      lastUsed: 'default'
    })
    if (!registry.data.profiles.some((p) => p.id === 'default')) {
      registry.data.profiles.unshift({ id: 'default', name: 'Personal', color: PROFILE_COLORS[0] })
    }
  }
  return registry
}

export const listProfiles = (): Profile[] => reg().data.profiles
export const lastUsedProfileId = (): string => {
  const r = reg().data
  return r.profiles.some((p) => p.id === r.lastUsed) ? r.lastUsed : 'default'
}
export function markLastUsed(id: string): void {
  reg().data.lastUsed = id
  reg().save()
}

export function createProfile(name: string, color: string): Profile {
  const profile: Profile = { id: uid().slice(0, 8), name: name.trim().slice(0, 40) || 'Profile', color }
  reg().data.profiles.push(profile)
  reg().save()
  broadcast('profiles')
  return profile
}

export function updateProfile(id: string, patch: Partial<Pick<Profile, 'name' | 'color'>>): void {
  const p = reg().data.profiles.find((x) => x.id === id)
  if (!p) return
  if (patch.name !== undefined) p.name = patch.name.trim().slice(0, 40) || p.name
  if (patch.color !== undefined) p.color = patch.color
  reg().save()
  contexts.get(id)?.refreshInfo()
  broadcast('profiles')
}

export async function deleteProfile(id: string): Promise<void> {
  if (id === 'default') return
  const ctx = contexts.get(id)
  if (ctx) {
    await ctx.session.clearStorageData()
    await ctx.session.clearCache()
    ctx.dispose()
    contexts.delete(id)
  }
  reg().data.profiles = reg().data.profiles.filter((p) => p.id !== id)
  if (reg().data.lastUsed === id) reg().data.lastUsed = 'default'
  reg().flush()
  fs.rmSync(path.join(profilesRoot(), id), { recursive: true, force: true })
  broadcast('profiles')
}

// ───────────────────────────── profile context ─────────────────────────────

const contexts = new Map<string, ProfileContext>()

export function getContext(profileId: string): ProfileContext {
  let ctx = contexts.get(profileId)
  if (!ctx) {
    const profile = listProfiles().find((p) => p.id === profileId) ?? listProfiles()[0]
    ctx = new ProfileContext(profile, false)
    contexts.set(profile.id, ctx)
  }
  return ctx
}

export function createIncognitoContext(): ProfileContext {
  return new ProfileContext({ id: `incognito-${uid().slice(0, 8)}`, name: 'Private', color: '#8b949e' }, true)
}

export function activeContexts(): ProfileContext[] {
  return [...contexts.values()]
}

const GRANTED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'keyboardLock', 'speaker-selection'])
const PROMPTED: Record<string, string> = {
  media: 'use your camera and/or microphone',
  geolocation: 'know your location',
  notifications: 'show notifications',
  'clipboard-read': 'see text and images copied to the clipboard',
  midi: 'use your MIDI devices',
  midiSysex: 'use your MIDI devices'
}

export class ProfileContext {
  readonly id: string
  name: string
  color: string
  readonly session: Session
  readonly bookmarks: JsonStore<Bookmark[]>
  readonly history: JsonStore<HistoryEntry[]>
  readonly downloads: JsonStore<DownloadEntry[]>
  readonly sessionTabs: JsonStore<{ urls: string[] }>
  private live = new Map<string, ElectronDownload>()
  private grants = new Map<string, boolean>()
  private downloadTimer: NodeJS.Timeout | null = null

  constructor(
    profile: Profile,
    readonly incognito: boolean
  ) {
    this.id = profile.id
    this.name = profile.name
    this.color = profile.color
    const dir = path.join(profilesRoot(), profile.id)
    const file = (n: string): string | null => (incognito ? null : path.join(dir, n))
    this.session = incognito ? session.fromPartition(`incognito-${profile.id}`) : session.fromPartition(`persist:profile-${profile.id}`)
    this.bookmarks = new JsonStore<Bookmark[]>(file('bookmarks.json'), [], true)
    this.history = new JsonStore<HistoryEntry[]>(file('history.json'), [], true)
    this.downloads = new JsonStore<DownloadEntry[]>(file('downloads.json'), [], true)
    this.sessionTabs = new JsonStore<{ urls: string[] }>(file('session.json'), { urls: [] }, true)
    for (const d of this.downloads.data) if (d.state === 'progressing' || d.state === 'paused') d.state = 'interrupted'
    this.configureSession()
  }

  refreshInfo(): void {
    const p = listProfiles().find((x) => x.id === this.id)
    if (p) {
      this.name = p.name
      this.color = p.color
    }
  }

  dispose(): void {
    for (const s of [this.bookmarks, this.history, this.downloads, this.sessionTabs]) s.dispose()
  }

  // ── session setup ──
  private configureSession(): void {
    const ses = this.session
    adblock.attach(ses)

    ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      if (getSettings().sendDoNotTrack) {
        details.requestHeaders['DNT'] = '1'
        details.requestHeaders['Sec-GPC'] = '1'
      }
      cb({ requestHeaders: details.requestHeaders })
    })

    ses.setPermissionCheckHandler((_wc, permission, origin) => {
      return GRANTED.has(permission) || this.grants.get(`${origin}|${permission}`) === true
    })
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (GRANTED.has(permission)) return callback(true)
      const what = PROMPTED[permission]
      if (!what) return callback(false)
      let origin = details.requestingUrl
      try {
        origin = new URL(details.requestingUrl).origin
      } catch {
        /* keep as is */
      }
      const key = `${origin}|${permission}`
      const known = this.grants.get(key)
      if (known !== undefined) return callback(known)
      const win = (wc && BrowserWindow.fromWebContents(wc)) ?? BrowserWindow.getFocusedWindow() ?? undefined
      const opts = {
        type: 'question' as const,
        buttons: ['Allow', 'Block'],
        defaultId: 1,
        cancelId: 1,
        title: 'Permission request',
        message: `${origin} wants to ${what}`,
        detail: 'You can change this for the rest of this session by reloading the page.'
      }
      const p = win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)
      void p.then((r) => {
        const allow = r.response === 0
        this.grants.set(key, allow)
        callback(allow)
      })
    })

    ses.on('will-download', (_e, item) => this.trackDownload(item))
  }

  // ── downloads ──
  private trackDownload(item: ElectronDownload): void {
    const s = getSettings()
    const dir = s.downloadPath && fs.existsSync(s.downloadPath) ? s.downloadPath : app.getPath('downloads')
    const target = uniquePath(dir, item.getFilename())
    if (s.askDownloadLocation) item.setSaveDialogOptions({ defaultPath: target })
    else item.setSavePath(target)

    const entry: DownloadEntry = {
      id: uid(),
      url: item.getURL(),
      filename: item.getFilename(),
      savePath: target,
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      state: 'progressing',
      startedAt: Date.now()
    }
    this.downloads.data.unshift(entry)
    this.live.set(entry.id, item)
    this.notifyDownloads(true)

    item.on('updated', (_e, state) => {
      entry.receivedBytes = item.getReceivedBytes()
      entry.totalBytes = item.getTotalBytes()
      entry.savePath = item.getSavePath() || entry.savePath
      entry.filename = path.basename(entry.savePath) || entry.filename
      entry.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing'
      this.notifyDownloads()
    })
    item.once('done', (_e, state) => {
      entry.receivedBytes = item.getReceivedBytes()
      entry.savePath = item.getSavePath() || entry.savePath
      entry.filename = path.basename(entry.savePath) || entry.filename
      entry.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      this.live.delete(entry.id)
      this.notifyDownloads(true)
    })
  }

  private notifyDownloads(now = false): void {
    this.downloads.save()
    if (now) {
      if (this.downloadTimer) clearTimeout(this.downloadTimer)
      this.downloadTimer = null
      broadcast('downloads')
      return
    }
    if (this.downloadTimer) return
    this.downloadTimer = setTimeout(() => {
      this.downloadTimer = null
      broadcast('downloads')
    }, 300)
  }

  downloadAction(id: string, action: 'pause' | 'resume' | 'cancel' | 'open' | 'show' | 'remove'): void {
    const entry = this.downloads.data.find((d) => d.id === id)
    if (!entry) return
    const item = this.live.get(id)
    switch (action) {
      case 'pause':
        item?.pause()
        break
      case 'resume':
        if (item?.canResume()) item.resume()
        break
      case 'cancel':
        item?.cancel()
        break
      case 'open':
        if (entry.state === 'completed' && fs.existsSync(entry.savePath)) void shell.openPath(entry.savePath)
        break
      case 'show':
        if (fs.existsSync(entry.savePath)) shell.showItemInFolder(entry.savePath)
        else void shell.openPath(path.dirname(entry.savePath))
        break
      case 'remove':
        item?.cancel()
        this.downloads.data = this.downloads.data.filter((d) => d.id !== id)
        break
    }
    this.notifyDownloads(true)
  }

  clearDownloads(): void {
    this.downloads.data = this.downloads.data.filter((d) => d.state === 'progressing' || d.state === 'paused')
    this.notifyDownloads(true)
  }

  // ── bookmarks ──
  findBookmark(url: string): Bookmark | undefined {
    return this.bookmarks.data.find((b) => b.type === 'bookmark' && b.url === url)
  }

  addBookmark(b: { title: string; url?: string; type?: 'bookmark' | 'folder'; parentId?: string | null }): Bookmark {
    const type = b.type ?? 'bookmark'
    const parentId = b.parentId && this.bookmarks.data.some((x) => x.id === b.parentId && x.type === 'folder') ? b.parentId : null
    const bookmark: Bookmark = {
      id: uid(),
      type,
      title: (b.title || b.url || 'Untitled').slice(0, 300),
      url: type === 'bookmark' ? b.url : undefined,
      parentId,
      createdAt: Date.now()
    }
    this.bookmarks.data.push(bookmark)
    this.bookmarks.save()
    broadcast('bookmarks')
    return bookmark
  }

  updateBookmark(id: string, patch: Partial<Pick<Bookmark, 'title' | 'url' | 'parentId'>>): void {
    const b = this.bookmarks.data.find((x) => x.id === id)
    if (!b) return
    if (patch.title !== undefined) b.title = patch.title.slice(0, 300)
    if (patch.url !== undefined && b.type === 'bookmark') b.url = patch.url
    if (patch.parentId !== undefined && patch.parentId !== id) {
      const parentOk = patch.parentId === null || this.bookmarks.data.some((x) => x.id === patch.parentId && x.type === 'folder')
      if (parentOk) b.parentId = patch.parentId
    }
    this.bookmarks.save()
    broadcast('bookmarks')
  }

  removeBookmark(id: string): void {
    const doomed = new Set([id])
    for (let grew = true; grew; ) {
      grew = false
      for (const b of this.bookmarks.data) {
        if (b.parentId && doomed.has(b.parentId) && !doomed.has(b.id)) {
          doomed.add(b.id)
          grew = true
        }
      }
    }
    this.bookmarks.data = this.bookmarks.data.filter((b) => !doomed.has(b.id))
    this.bookmarks.save()
    broadcast('bookmarks')
  }

  // ── history ──
  addHistory(url: string, title: string): void {
    if (this.incognito || !/^https?:/i.test(url)) return
    const h = this.history.data
    const last = h[0]
    if (last && last.url === url && Date.now() - last.visitedAt < 5000) return
    h.unshift({ id: uid(), url, title: title || url, visitedAt: Date.now() })
    if (h.length > HISTORY_LIMIT) h.length = HISTORY_LIMIT
    this.history.save()
    broadcast('history')
  }

  updateHistoryTitle(url: string, title: string): void {
    if (this.incognito || !title) return
    const e = this.history.data.find((x) => x.url === url)
    if (e && e.title !== title) {
      e.title = title
      this.history.save()
    }
  }

  // ── browsing data ──
  async clearData(opts: { history: boolean; cache: boolean; cookies: boolean; downloads: boolean }): Promise<void> {
    if (opts.history) {
      this.history.data = []
      this.history.save()
      broadcast('history')
    }
    if (opts.downloads) this.clearDownloads()
    if (opts.cache) await this.session.clearCache()
    if (opts.cookies) {
      await this.session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem'] })
    }
  }
}

function uniquePath(dir: string, filename: string): string {
  const safe = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download'
  const ext = path.extname(safe)
  const base = path.basename(safe, ext)
  let candidate = path.join(dir, safe)
  for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`)
  return candidate
}
