import path from 'path'
import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  nativeTheme,
  shell,
  WebContentsView,
  type Input,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import type { Suggestion, TabInfo, WindowState } from '../shared/types'
import { adblock } from './adblock'
import { getSettings, updateSettings } from './data'
import { createIncognitoContext, getContext, markLastUsed, type ProfileContext } from './profiles'
import { JsonStore } from './store'
import { hostnameOf, internalBase, internalPageOf, internalUrl, isInternalUrl, resolveInput, search, toDisplayUrl } from './urls'

const TAB_STRIP_HEIGHT = 40
const DEFAULT_CHROME_HEIGHT = 84
const preloadPath = path.join(__dirname, '../preload/index.js')

export const controllers = new Set<BrowserWindowController>()

export function controllerForWebContents(id: number): BrowserWindowController | undefined {
  for (const c of controllers) if (c.owns(id)) return c
  return undefined
}

export function themeColors(): { strip: string; symbol: string; page: string } {
  return nativeTheme.shouldUseDarkColors
    ? { strip: '#16171a', symbol: '#e8eaed', page: '#202124' }
    : { strip: '#dde1e8', symbol: '#1f2328', page: '#ffffff' }
}

interface Tab {
  view: WebContentsView
  pinned: boolean
  title: string
  favicon?: string
}

interface WinState {
  width: number
  height: number
  maximized: boolean
}
let winStore: JsonStore<WinState> | null = null
const winState = (): JsonStore<WinState> =>
  (winStore ??= new JsonStore<WinState>(path.join(app.getPath('userData'), 'window-state.json'), {
    width: 1280,
    height: 820,
    maximized: false
  }))

export interface OpenWindowOptions {
  profileId?: string
  incognito?: boolean
  urls?: string[]
  /** apply the "on startup" setting (session restore / homepage) */
  startup?: boolean
}

export function openBrowserWindow(opts: OpenWindowOptions = {}): BrowserWindowController {
  const ctx = opts.incognito ? createIncognitoContext() : getContext(opts.profileId ?? 'default')
  if (!opts.incognito) markLastUsed(ctx.id)
  return new BrowserWindowController(ctx, opts)
}

export class BrowserWindowController {
  readonly win: BrowserWindow
  readonly chrome: WebContentsView
  private tabs: Tab[] = []
  private activeId: number | null = null
  private chromeHeight = DEFAULT_CHROME_HEIGHT
  private expanded = false
  private htmlFullscreen = false
  private fullscreenBeforeHtml = false
  private closedTabs: string[] = []
  private stateTimer: NodeJS.Timeout | null = null
  private lastFind = ''

  constructor(
    readonly ctx: ProfileContext,
    opts: OpenWindowOptions
  ) {
    const colors = themeColors()
    const saved = winState().data
    this.win = new BrowserWindow({
      width: opts.incognito ? 1100 : saved.width,
      height: opts.incognito ? 760 : saved.height,
      minWidth: 560,
      minHeight: 380,
      show: false,
      backgroundColor: colors.strip,
      title: ctx.incognito ? 'Explorer (Private)' : 'Explorer',
      icon: path.join(__dirname, '../../resources/icon.png'),
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: colors.strip, symbolColor: colors.symbol, height: TAB_STRIP_HEIGHT }
    })
    if (!opts.incognito && saved.maximized) this.win.maximize()

    this.chrome = new WebContentsView({
      webPreferences: {
        preload: preloadPath,
        additionalArguments: [`--internal-base=${internalBase}`],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.chrome.setBackgroundColor('#00000000')
    this.win.contentView.addChildView(this.chrome)
    this.chrome.webContents.on('before-input-event', (e, input) => this.handleKey(e, input))
    void this.chrome.webContents.loadURL(internalUrl('chrome'))
    controllers.add(this)

    const relayout = (): void => this.layout()
    this.win.on('resize', relayout)
    this.win.on('maximize', relayout)
    this.win.on('unmaximize', relayout)
    this.win.on('enter-full-screen', () => {
      relayout()
      this.scheduleState()
    })
    this.win.on('leave-full-screen', () => {
      relayout()
      this.scheduleState()
    })
    this.win.on('focus', () => {
      if (!this.expanded) this.activeTab()?.view.webContents.focus()
    })
    this.win.on('close', () => {
      if (!ctx.incognito) {
        if (!this.win.isFullScreen() && !this.win.isMinimized()) {
          const b = this.win.isMaximized() ? this.win.getNormalBounds() : this.win.getBounds()
          winState().data = { width: b.width, height: b.height, maximized: this.win.isMaximized() }
          winState().save()
        }
        this.saveSession()
      }
    })
    this.win.on('closed', () => {
      controllers.delete(this)
      for (const t of this.tabs) if (!t.view.webContents.isDestroyed()) t.view.webContents.close()
      this.tabs = []
      if (ctx.incognito) void ctx.session.clearStorageData().then(() => ctx.session.clearCache())
    })
    // the window itself loads no page, so 'ready-to-show' never fires: show once the UI chrome has rendered
    const show = (): void => {
      if (!this.win.isDestroyed() && !this.win.isVisible()) this.win.show()
    }
    this.chrome.webContents.once('did-finish-load', () => setTimeout(show, 50))
    setTimeout(show, 3000)
    this.layout()

    let urls = opts.urls?.length ? opts.urls : null
    if (!urls && opts.startup && !ctx.incognito) {
      const s = getSettings()
      if (s.startup === 'restore' && ctx.sessionTabs.data.urls.length) urls = ctx.sessionTabs.data.urls
      else if (s.startup === 'homepage') urls = [s.homepage]
    }
    for (const u of urls ?? ['browser://newtab']) this.createTab(u, { activate: false })
    if (this.tabs.length) this.activate(this.tabs[this.tabs.length - 1].view.webContents.id)
  }

  // ───────────── lookup helpers ─────────────
  owns(wcId: number): boolean {
    return this.chrome.webContents.id === wcId || this.tabs.some((t) => t.view.webContents.id === wcId)
  }
  private find(id: number): Tab | undefined {
    return this.tabs.find((t) => t.view.webContents.id === id)
  }
  private activeTab(): Tab | undefined {
    return this.activeId === null ? undefined : this.find(this.activeId)
  }
  private target(tabId?: number): Tab | undefined {
    return (tabId !== undefined ? this.find(tabId) : undefined) ?? this.activeTab()
  }

  // ───────────── layout ─────────────
  layout(): void {
    if (this.win.isDestroyed()) return
    const [width, height] = this.win.getContentSize()
    const ch = this.htmlFullscreen ? 0 : this.chromeHeight
    this.chrome.setVisible(!this.htmlFullscreen)
    this.chrome.setBounds({ x: 0, y: 0, width, height: this.expanded && !this.htmlFullscreen ? height : ch })
    this.activeTab()?.view.setBounds({ x: 0, y: ch, width, height: Math.max(0, height - ch) })
  }

  setChromeHeight(h: number): void {
    const next = Math.max(TAB_STRIP_HEIGHT, Math.min(300, Math.round(h)))
    if (next === this.chromeHeight) return
    this.chromeHeight = next
    this.layout()
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded
    this.layout()
  }

  applyTheme(): void {
    if (this.win.isDestroyed()) return
    const c = themeColors()
    this.win.setBackgroundColor(c.strip)
    this.win.setTitleBarOverlay({ color: c.strip, symbolColor: c.symbol, height: TAB_STRIP_HEIGHT })
    for (const t of this.tabs) t.view.setBackgroundColor(c.page)
  }

  // ───────────── state ─────────────
  state(): WindowState {
    const settings = getSettings()
    const active = this.activeTab()
    const activeUrl = active ? active.view.webContents.getURL() : ''
    const display = toDisplayUrl(activeUrl)
    return {
      tabs: this.tabs.map((t) => this.tabInfo(t)),
      activeId: this.activeId,
      profileId: this.ctx.id,
      profileName: this.ctx.name,
      profileColor: this.ctx.color,
      incognito: this.ctx.incognito,
      fullscreen: this.win.isFullScreen(),
      bookmarked: !!display && !!this.ctx.findBookmark(display),
      adblockEnabled: settings.adblockEnabled && !settings.adblockAllowlist.includes(hostnameOf(activeUrl)),
      adblockGlobal: settings.adblockEnabled
    }
  }

  private tabInfo(t: Tab): TabInfo {
    const wc = t.view.webContents
    const real = wc.getURL()
    const url = toDisplayUrl(real)
    let security: TabInfo['security'] = 'none'
    if (isInternalUrl(real)) security = 'internal'
    else if (/^https:/i.test(real)) security = 'secure'
    else if (/^http:/i.test(real)) security = 'insecure'
    const nav = wc.navigationHistory
    return {
      id: wc.id,
      title: t.title || url || 'New Tab',
      url,
      favicon: t.favicon,
      loading: wc.isLoading(),
      canGoBack: nav.canGoBack(),
      canGoForward: nav.canGoForward(),
      pinned: t.pinned,
      audible: wc.isCurrentlyAudible(),
      muted: wc.isAudioMuted(),
      blocked: adblock.blockedFor(wc.id),
      security
    }
  }

  scheduleState(): void {
    if (this.stateTimer || this.win.isDestroyed()) return
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null
      if (this.win.isDestroyed() || this.chrome.webContents.isDestroyed()) return
      this.chrome.webContents.send('state', this.state())
      const active = this.activeTab()
      if (active) this.win.setTitle(`${active.title || 'New Tab'} - Explorer`)
    }, 30)
  }

  // ───────────── tabs ─────────────
  createTab(input?: string, opts: { activate?: boolean; index?: number } = {}): number {
    const settings = getSettings()
    const url = input ? resolveInput(input, settings.searchEngine) || internalUrl('newtab') : internalUrl('newtab')
    const view = new WebContentsView({
      webPreferences: {
        session: this.ctx.session,
        preload: preloadPath,
        additionalArguments: [`--internal-base=${internalBase}`],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true
      }
    })
    view.setBackgroundColor(themeColors().page)
    const tab: Tab = { view, pinned: false, title: '' }
    const wc = view.webContents
    const index = opts.index ?? this.tabs.length
    this.tabs.splice(index, 0, tab)
    this.wireTab(tab)
    wc.loadURL(url).catch(() => undefined)
    if (opts.activate !== false) this.activate(wc.id)
    this.scheduleState()
    return wc.id
  }

  private wireTab(tab: Tab): void {
    const wc = tab.view.webContents
    const update = (): void => this.scheduleState()

    wc.on('page-title-updated', (_e, title) => {
      tab.title = title
      if (!isInternalUrl(wc.getURL())) this.ctx.updateHistoryTitle(wc.getURL(), title)
      update()
    })
    wc.on('page-favicon-updated', (_e, icons) => {
      tab.favicon = icons[0]
      update()
    })
    wc.on('did-start-loading', update)
    wc.on('did-stop-loading', update)
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        adblock.resetTab(wc.id)
        tab.favicon = undefined
      }
      update()
    })
    wc.on('did-navigate', (_e, url) => {
      if (!isInternalUrl(url)) this.ctx.addHistory(url, wc.getTitle())
      update()
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame && !isInternalUrl(url)) this.ctx.addHistory(url, wc.getTitle())
      update()
    })
    wc.on('audio-state-changed', update)
    wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || isInternalUrl(failedUrl)) return
      wc.loadURL(internalUrl('error', { url: failedUrl, code: String(code), desc })).catch(() => undefined)
    })
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return
      wc.loadURL(internalUrl('error', { url: wc.getURL(), code: '-1', desc: `The page crashed (${details.reason})` })).catch(() => undefined)
    })

    wc.on('will-navigate', (e, url) => this.guardNavigation(e, url, wc))
    wc.on('will-redirect', (e, url) => this.guardNavigation(e, url, wc))

    wc.setWindowOpenHandler((details) => {
      const { url, disposition } = details
      if (isInternalUrl(url) && !isInternalUrl(wc.getURL())) return { action: 'deny' }
      if (/^(mailto|tel):/i.test(url)) {
        void shell.openExternal(url)
        return { action: 'deny' }
      }
      if (!/^(https?:|about:blank)/i.test(url)) return { action: 'deny' }
      if ((disposition === 'new-window' && details.features) || url === 'about:blank') {
        // real popups (OAuth, payment windows) keep their opener relationship
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
          }
        }
      }
      this.createTab(url, { activate: disposition !== 'background-tab', index: this.tabs.indexOf(tab) + 1 })
      return { action: 'deny' }
    })

    wc.on('enter-html-full-screen', () => {
      this.htmlFullscreen = true
      this.fullscreenBeforeHtml = this.win.isFullScreen()
      this.win.setFullScreen(true)
      this.layout()
    })
    wc.on('leave-html-full-screen', () => {
      this.htmlFullscreen = false
      if (!this.fullscreenBeforeHtml) this.win.setFullScreen(false)
      this.layout()
    })
    wc.on('found-in-page', (_e, r) => {
      if (this.activeTab() === tab && !this.chrome.webContents.isDestroyed()) {
        this.chrome.webContents.send('find-result', { matches: r.matches, active: r.activeMatchOrdinal })
      }
    })
    wc.on('before-input-event', (e, input) => this.handleKey(e, input))
    wc.on('context-menu', (_e, params) => this.pageContextMenu(wc, params))
  }

  private guardNavigation(e: { preventDefault: () => void }, url: string, wc: WebContents): void {
    if (isInternalUrl(url)) {
      if (!isInternalUrl(wc.getURL())) e.preventDefault()
      return
    }
    if (/^(https?:|about:blank|blob:|data:)/i.test(url)) return
    if (/^(mailto|tel):/i.test(url)) void shell.openExternal(url)
    e.preventDefault()
  }

  activate(id: number): void {
    const tab = this.find(id)
    if (!tab) return
    const prev = this.activeTab()
    if (prev && prev !== tab) {
      this.win.contentView.removeChildView(prev.view)
      this.closeFindFor(prev)
    }
    this.activeId = id
    this.win.contentView.addChildView(tab.view)
    this.win.contentView.addChildView(this.chrome) // keep browser UI above the page
    this.layout()
    if (internalPageOf(tab.view.webContents.getURL()) === 'newtab' || tab.view.webContents.getURL() === '') {
      this.focusAddress()
    } else {
      tab.view.webContents.focus()
    }
    this.scheduleState()
  }

  closeTab(id: number): void {
    const idx = this.tabs.findIndex((t) => t.view.webContents.id === id)
    if (idx < 0) return
    const tab = this.tabs[idx]
    const wc = tab.view.webContents
    const url = toDisplayUrl(wc.getURL())
    if (url && !isInternalUrl(wc.getURL()) && !this.ctx.incognito) this.closedTabs.push(url)
    if (this.closedTabs.length > 25) this.closedTabs.shift()

    this.tabs.splice(idx, 1)
    adblock.resetTab(id)
    if (this.tabs.length === 0) {
      this.activeId = null
      this.win.contentView.removeChildView(tab.view)
      if (!wc.isDestroyed()) wc.close()
      this.win.close()
      return
    }
    if (this.activeId === id) {
      this.win.contentView.removeChildView(tab.view)
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)]
      this.activeId = null
      this.activate(next.view.webContents.id)
    }
    if (!wc.isDestroyed()) wc.close()
    this.scheduleState()
  }

  reopenClosedTab(): void {
    const url = this.closedTabs.pop()
    if (url) this.createTab(url)
  }

  moveTab(id: number, to: number): void {
    const from = this.tabs.findIndex((t) => t.view.webContents.id === id)
    if (from < 0) return
    const tab = this.tabs[from]
    const pinnedCount = this.tabs.filter((t) => t.pinned).length
    let index = Math.max(0, Math.min(to, this.tabs.length - 1))
    index = tab.pinned ? Math.min(index, pinnedCount - 1) : Math.max(index, pinnedCount)
    this.tabs.splice(from, 1)
    this.tabs.splice(index, 0, tab)
    this.scheduleState()
  }

  togglePin(id: number): void {
    const tab = this.find(id)
    if (!tab) return
    tab.pinned = !tab.pinned
    this.tabs.splice(this.tabs.indexOf(tab), 1)
    const pinnedCount = this.tabs.filter((t) => t.pinned).length
    this.tabs.splice(tab.pinned ? pinnedCount : pinnedCount, 0, tab)
    this.scheduleState()
  }

  selectRelative(delta: number): void {
    if (this.tabs.length < 2 || this.activeId === null) return
    const i = this.tabs.findIndex((t) => t.view.webContents.id === this.activeId)
    this.activate(this.tabs[(i + delta + this.tabs.length) % this.tabs.length].view.webContents.id)
  }

  /** Opens (or focuses) an internal page such as settings in a tab. */
  openInternal(page: string): void {
    const existing = this.tabs.find((t) => internalPageOf(t.view.webContents.getURL()) === page)
    if (existing) this.activate(existing.view.webContents.id)
    else this.createTab(`browser://${page}`)
  }

  // ───────────── navigation ─────────────
  navigate(input: string, opts: { tabId?: number; newTab?: boolean } = {}): void {
    const url = resolveInput(input, getSettings().searchEngine)
    if (!url) return
    if (opts.newTab) {
      this.createTab(url)
      return
    }
    const tab = this.target(opts.tabId)
    if (!tab) this.createTab(url)
    else {
      tab.view.webContents.loadURL(url).catch(() => undefined)
      tab.view.webContents.focus()
    }
  }

  back(): void {
    const nav = this.activeTab()?.view.webContents.navigationHistory
    if (nav?.canGoBack()) nav.goBack()
  }
  forward(): void {
    const nav = this.activeTab()?.view.webContents.navigationHistory
    if (nav?.canGoForward()) nav.goForward()
  }
  reload(hard = false): void {
    const wc = this.activeTab()?.view.webContents
    if (!wc) return
    const real = wc.getURL()
    if (internalPageOf(real) === 'error') {
      const failed = new URL(real).searchParams.get('url')
      if (failed) {
        wc.loadURL(failed).catch(() => undefined)
        return
      }
    }
    if (hard) wc.reloadIgnoringCache()
    else wc.reload()
  }
  stop(): void {
    this.activeTab()?.view.webContents.stop()
  }
  home(): void {
    this.navigate(getSettings().homepage || 'browser://newtab')
  }

  zoom(dir: 'in' | 'out' | 'reset'): void {
    const wc = this.activeTab()?.view.webContents
    if (!wc) return
    const next = dir === 'reset' ? 0 : wc.getZoomLevel() + (dir === 'in' ? 0.5 : -0.5)
    wc.setZoomLevel(Math.max(-3, Math.min(5, next)))
  }

  devtools(): void {
    this.activeTab()?.view.webContents.openDevTools({ mode: 'detach' })
  }
  print(): void {
    this.activeTab()?.view.webContents.print()
  }

  // ───────────── find in page ─────────────
  findStart(text: string, forward: boolean, matchCase: boolean): void {
    const wc = this.activeTab()?.view.webContents
    if (!wc) return
    if (!text) {
      wc.stopFindInPage('clearSelection')
      this.lastFind = ''
      return
    }
    const findNext = text === this.lastFind
    this.lastFind = text
    wc.findInPage(text, { forward, findNext, matchCase })
  }
  findStop(): void {
    this.closeFindFor(this.activeTab())
    this.activeTab()?.view.webContents.focus()
  }
  private closeFindFor(tab?: Tab): void {
    this.lastFind = ''
    if (tab && !tab.view.webContents.isDestroyed()) tab.view.webContents.stopFindInPage('clearSelection')
  }

  // ───────────── bookmarks / ad block ─────────────
  toggleBookmark(): void {
    const tab = this.activeTab()
    if (!tab || isInternalUrl(tab.view.webContents.getURL())) return
    const url = toDisplayUrl(tab.view.webContents.getURL())
    const existing = this.ctx.findBookmark(url)
    if (existing) this.ctx.removeBookmark(existing.id)
    else this.ctx.addBookmark({ title: tab.title || url, url })
    this.scheduleState()
  }

  toggleSiteAdblock(): void {
    const tab = this.activeTab()
    if (!tab) return
    const host = hostnameOf(tab.view.webContents.getURL())
    if (!host) return
    const list = getSettings().adblockAllowlist
    updateSettings({ adblockAllowlist: list.includes(host) ? list.filter((h) => h !== host) : [...list, host] })
    tab.view.webContents.reload()
  }

  suggestionsFor(query: string): Suggestion[] {
    const q = query.trim()
    if (!q) return []
    const lower = q.toLowerCase()
    const out: Suggestion[] = []
    const seen = new Set<string>()
    const push = (s: Suggestion): void => {
      const key = `${s.kind === 'search' ? 's:' : ''}${s.url ?? s.text}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push(s)
      }
    }
    const engine = getSettings().searchEngine
    const resolved = resolveInput(q, engine)
    const isNavigation = !!resolved && resolved !== search(q, engine)
    push(isNavigation ? { kind: 'url', text: q, url: resolved } : { kind: 'search', text: q })

    let matches = 0
    for (const b of this.ctx.bookmarks.data) {
      if (b.type === 'bookmark' && b.url && (b.title.toLowerCase().includes(lower) || b.url.toLowerCase().includes(lower))) {
        push({ kind: 'bookmark', text: b.title, title: b.title, url: b.url })
        if (++matches >= 3) break
      }
    }
    matches = 0
    for (const h of this.ctx.history.data) {
      if (h.title.toLowerCase().includes(lower) || h.url.toLowerCase().includes(lower)) {
        push({ kind: 'history', text: h.title, title: h.title, url: h.url })
        if (++matches >= 5) break
      }
    }
    if (isNavigation) push({ kind: 'search', text: q })
    return out.slice(0, 8)
  }

  // ───────────── menus ─────────────
  tabContextMenu(id: number): void {
    const tab = this.find(id)
    if (!tab) return
    const wc = tab.view.webContents
    const idx = this.tabs.indexOf(tab)
    const template: MenuItemConstructorOptions[] = [
      { label: 'New tab to the right', click: () => this.createTab(undefined, { index: idx + 1 }) },
      { type: 'separator' },
      { label: 'Reload', click: () => wc.reload() },
      { label: 'Duplicate', click: () => this.createTab(toDisplayUrl(wc.getURL()), { index: idx + 1 }) },
      { label: tab.pinned ? 'Unpin' : 'Pin', click: () => this.togglePin(id) },
      {
        label: wc.isAudioMuted() ? 'Unmute site' : 'Mute site',
        click: () => {
          wc.setAudioMuted(!wc.isAudioMuted())
          this.scheduleState()
        }
      },
      { type: 'separator' },
      { label: 'Close', click: () => this.closeTab(id) },
      {
        label: 'Close other tabs',
        enabled: this.tabs.length > 1,
        click: () => this.tabs.filter((t) => t !== tab && !t.pinned).forEach((t) => this.closeTab(t.view.webContents.id))
      },
      {
        label: 'Close tabs to the right',
        enabled: idx < this.tabs.length - 1,
        click: () =>
          this.tabs
            .slice(idx + 1)
            .filter((t) => !t.pinned)
            .forEach((t) => this.closeTab(t.view.webContents.id))
      },
      { type: 'separator' },
      { label: 'Reopen closed tab', enabled: this.closedTabs.length > 0, click: () => this.reopenClosedTab() }
    ]
    Menu.buildFromTemplate(template).popup({ window: this.win })
  }

  private pageContextMenu(wc: WebContents, p: Electron.ContextMenuParams): void {
    const t: MenuItemConstructorOptions[] = []
    const sep: MenuItemConstructorOptions = { type: 'separator' }
    const internal = isInternalUrl(wc.getURL())
    const nextIndex = (): number => this.tabs.findIndex((x) => x.view.webContents === wc) + 1

    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) t.push({ label: s, click: () => wc.replaceMisspelling(s) })
      if (!p.dictionarySuggestions.length) t.push({ label: 'No suggestions', enabled: false })
      t.push(sep)
    }
    if (p.linkURL && !internal) {
      t.push(
        { label: 'Open link in new tab', click: () => this.createTab(p.linkURL, { activate: false, index: nextIndex() }) },
        { label: 'Open link in private window', click: () => openBrowserWindow({ incognito: true, urls: [p.linkURL] }) },
        { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
        sep
      )
    }
    if (p.mediaType === 'image' && p.srcURL) {
      t.push(
        { label: 'Open image in new tab', click: () => this.createTab(p.srcURL, { index: nextIndex() }) },
        { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
        { label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) },
        sep
      )
    }
    if (p.isEditable) {
      t.push(
        { label: 'Undo', role: 'undo', enabled: p.editFlags.canUndo },
        { label: 'Redo', role: 'redo', enabled: p.editFlags.canRedo },
        sep,
        { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
        { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
        { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
        { label: 'Select all', role: 'selectAll' }
      )
    } else if (p.selectionText) {
      const short = p.selectionText.length > 30 ? p.selectionText.slice(0, 30) + '…' : p.selectionText
      t.push(
        { label: 'Copy', role: 'copy' },
        {
          label: `Search for “${short}”`,
          click: () => this.createTab(search(p.selectionText, getSettings().searchEngine), { index: nextIndex() })
        }
      )
    } else if (!p.linkURL && p.mediaType === 'none') {
      const nav = wc.navigationHistory
      t.push(
        { label: 'Back', enabled: nav.canGoBack(), click: () => nav.goBack() },
        { label: 'Forward', enabled: nav.canGoForward(), click: () => nav.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        sep,
        { label: 'Print…', click: () => wc.print() }
      )
      if (!internal) t.push({ label: 'View page source', click: () => this.createTab('view-source:' + wc.getURL()) })
    }
    if (t.length && t[t.length - 1].type !== 'separator') t.push(sep)
    t.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) })
    Menu.buildFromTemplate(t).popup({ window: this.win })
  }

  // ───────────── keyboard shortcuts ─────────────
  private handleKey(event: Electron.Event, input: Input): void {
    if (input.type !== 'keyDown') return
    const ctrl = input.control || input.meta
    const key = input.key.toLowerCase()
    const run = (fn: () => void): boolean => {
      fn()
      return true
    }
    const handled = ((): boolean => {
      if (ctrl && !input.alt) {
        if (input.shift) {
          switch (key) {
            case 't': return run(() => this.reopenClosedTab())
            case 'n': return run(() => openBrowserWindow({ incognito: true }))
            case 'b': return run(() => updateSettings({ showBookmarksBar: !getSettings().showBookmarksBar }))
            case 'i': return run(() => this.devtools())
            case 'r': return run(() => this.reload(true))
            case 'delete': return run(() => this.openInternal('history'))
            case 'tab': return run(() => this.selectRelative(-1))
            case '=':
            case '+': return run(() => this.zoom('in'))
          }
          return false
        }
        if (/^[1-9]$/.test(key)) {
          const n = Number(key)
          const target = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1]
          if (target) this.activate(target.view.webContents.id)
          return true
        }
        switch (key) {
          case 't': return run(() => this.createTab())
          case 'n': return run(() => openBrowserWindow({ profileId: this.ctx.incognito ? undefined : this.ctx.id }))
          case 'w':
          case 'f4': return run(() => this.activeId !== null && this.closeTab(this.activeId))
          case 'tab':
          case 'pagedown': return run(() => this.selectRelative(1))
          case 'pageup': return run(() => this.selectRelative(-1))
          case 'l':
          case 'k':
          case 'e': return run(() => this.focusAddress())
          case 'r': return run(() => this.reload())
          case 'd': return run(() => this.toggleBookmark())
          case 'h': return run(() => this.openInternal('history'))
          case 'j': return run(() => this.openInternal('downloads'))
          case 'f': return run(() => this.openFind())
          case 'p': return run(() => this.print())
          case '=':
          case '+': return run(() => this.zoom('in'))
          case '-': return run(() => this.zoom('out'))
          case '0': return run(() => this.zoom('reset'))
        }
        return false
      }
      if (input.alt && !ctrl) {
        switch (key) {
          case 'arrowleft': return run(() => this.back())
          case 'arrowright': return run(() => this.forward())
          case 'home': return run(() => this.home())
        }
        return false
      }
      switch (key) {
        case 'f5': return run(() => this.reload())
        case 'f6': return run(() => this.focusAddress())
        case 'f11': return run(() => this.win.setFullScreen(!this.win.isFullScreen()))
        case 'f12': return run(() => this.devtools())
      }
      return false
    })()
    if (handled) event.preventDefault()
  }

  focusAddress(): void {
    if (this.chrome.webContents.isDestroyed()) return
    this.chrome.webContents.focus()
    this.chrome.webContents.send('focus-address')
  }
  openFind(): void {
    this.chrome.webContents.focus()
    this.chrome.webContents.send('open-find')
  }

  // ───────────── session ─────────────
  saveSession(): void {
    if (this.ctx.incognito) return
    const urls = this.tabs.map((t) => toDisplayUrl(t.view.webContents.getURL())).filter((u) => u && !/^view-source:/.test(u))
    this.ctx.sessionTabs.data = { urls }
    this.ctx.sessionTabs.flush()
  }

  focus(): void {
    if (this.win.isMinimized()) this.win.restore()
    this.win.focus()
  }
}
