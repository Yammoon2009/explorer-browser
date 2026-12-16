import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { InvokeApi } from '../shared/api'
import { adblock } from './adblock'
import { broadcast, getSettings, updateSettings } from './data'
import { disablePin, pinStatus, recoverPin, regenerateRecovery, setPin, skipPinSetup, verifyPin } from './pin'
import { createProfile, deleteProfile, listProfiles, updateProfile } from './profiles'
import { controllerForWebContents, controllers, openBrowserWindow, type BrowserWindowController } from './window'
import { isInternalUrl } from './urls'

interface Hooks {
  lockWindow: () => BrowserWindow | null
  isUnlocked: () => boolean
  onUnlock: () => void
}
let hooks: Hooks
/** set once the lock screen has produced a new PIN/recovery code; 'pin:continue' then lets the user in */
let pendingUnlock = false

type Caller =
  | { kind: 'lock' }
  | { kind: 'chrome'; ctrl: BrowserWindowController }
  | { kind: 'page'; ctrl: BrowserWindowController; tabId: number }

/** Identify who is calling and refuse anything that is not one of our own UI pages. */
function identify(e: IpcMainInvokeEvent): Caller {
  if (!e.senderFrame || e.senderFrame.parent || !isInternalUrl(e.senderFrame.url)) {
    throw new Error('Untrusted sender')
  }
  const lock = hooks.lockWindow()
  if (lock && !lock.isDestroyed() && lock.webContents.id === e.sender.id) return { kind: 'lock' }
  if (!hooks.isUnlocked()) throw new Error('Browser is locked')
  const ctrl = controllerForWebContents(e.sender.id)
  if (!ctrl) throw new Error('Unknown window')
  return ctrl.chrome.webContents.id === e.sender.id ? { kind: 'chrome', ctrl } : { kind: 'page', ctrl, tabId: e.sender.id }
}

type Access = 'window' | 'chrome' | 'lock' | 'window+lock'
type Handler<K extends keyof InvokeApi> = (c: Caller, ...args: Parameters<InvokeApi[K]>) => Awaited<ReturnType<InvokeApi[K]>> | ReturnType<InvokeApi[K]>

function ctrlOf(c: Caller): BrowserWindowController {
  if (c.kind === 'lock') throw new Error('Not allowed')
  return c.ctrl
}

export function registerIpc(h: Hooks): void {
  hooks = h

  const access: Record<keyof InvokeApi, Access> = {
    'state:get': 'chrome',
    'chrome:setExpanded': 'chrome',
    'chrome:setHeight': 'chrome',
    'tabs:new': 'window',
    'tabs:close': 'chrome',
    'tabs:activate': 'chrome',
    'tabs:move': 'chrome',
    'tabs:contextMenu': 'chrome',
    'nav:go': 'window',
    'nav:back': 'chrome',
    'nav:forward': 'chrome',
    'nav:reload': 'chrome',
    'nav:stop': 'chrome',
    'nav:home': 'chrome',
    'find:start': 'chrome',
    'find:stop': 'chrome',
    'window:new': 'chrome',
    'window:devtools': 'chrome',
    'window:print': 'chrome',
    'window:zoom': 'chrome',
    suggest: 'chrome',
    'site:toggleAdblock': 'chrome',
    'bookmarks:list': 'window',
    'bookmarks:toggleCurrent': 'chrome',
    'bookmarks:add': 'window',
    'bookmarks:update': 'window',
    'bookmarks:remove': 'window',
    'history:list': 'window',
    'history:remove': 'window',
    'history:clear': 'window',
    'downloads:list': 'window',
    'downloads:pause': 'window',
    'downloads:resume': 'window',
    'downloads:cancel': 'window',
    'downloads:open': 'window',
    'downloads:show': 'window',
    'downloads:remove': 'window',
    'downloads:clear': 'window',
    'settings:get': 'window',
    'settings:set': 'window',
    'profiles:list': 'window',
    'profiles:create': 'window',
    'profiles:update': 'window',
    'profiles:delete': 'window',
    'profiles:open': 'window',
    'data:clear': 'window',
    'adblock:status': 'window',
    'adblock:refresh': 'window',
    'pin:status': 'window+lock',
    'pin:set': 'window+lock',
    'pin:disable': 'window',
    'pin:verify': 'lock',
    'pin:recover': 'lock',
    'pin:newRecovery': 'window',
    'pin:continue': 'lock',
    'pin:skipSetup': 'lock',
    'pin:quit': 'lock'
  }

  const handlers: { [K in keyof InvokeApi]: Handler<K> } = {
    'state:get': (c) => ctrlOf(c).state(),
    'chrome:setExpanded': (c, v) => ctrlOf(c).setExpanded(!!v),
    'chrome:setHeight': (c, v) => ctrlOf(c).setChromeHeight(Number(v)),
    'tabs:new': (c, url) => void ctrlOf(c).createTab(url),
    'tabs:close': (c, id) => ctrlOf(c).closeTab(id),
    'tabs:activate': (c, id) => ctrlOf(c).activate(id),
    'tabs:move': (c, id, i) => ctrlOf(c).moveTab(id, i),
    'tabs:contextMenu': (c, id) => ctrlOf(c).tabContextMenu(id),
    'nav:go': (c, input, newTab) => ctrlOf(c).navigate(String(input), { newTab, tabId: c.kind === 'page' ? c.tabId : undefined }),
    'nav:back': (c) => ctrlOf(c).back(),
    'nav:forward': (c) => ctrlOf(c).forward(),
    'nav:reload': (c, hard) => ctrlOf(c).reload(hard),
    'nav:stop': (c) => ctrlOf(c).stop(),
    'nav:home': (c) => ctrlOf(c).home(),
    'find:start': (c, text, fwd, mc) => ctrlOf(c).findStart(String(text), !!fwd, !!mc),
    'find:stop': (c) => ctrlOf(c).findStop(),
    'window:new': (c, opts) => {
      const ctrl = ctrlOf(c)
      openBrowserWindow({ profileId: opts?.profileId ?? (ctrl.ctx.incognito ? undefined : ctrl.ctx.id), incognito: opts?.incognito })
    },
    'window:devtools': (c) => ctrlOf(c).devtools(),
    'window:print': (c) => ctrlOf(c).print(),
    'window:zoom': (c, d) => ctrlOf(c).zoom(d),
    suggest: (c, q) => ctrlOf(c).suggestionsFor(String(q)),
    'site:toggleAdblock': (c) => ctrlOf(c).toggleSiteAdblock(),

    'bookmarks:list': (c) => ctrlOf(c).ctx.bookmarks.data,
    'bookmarks:toggleCurrent': (c) => ctrlOf(c).toggleBookmark(),
    'bookmarks:add': (c, b) => ctrlOf(c).ctx.addBookmark(b),
    'bookmarks:update': (c, id, patch) => ctrlOf(c).ctx.updateBookmark(id, patch),
    'bookmarks:remove': (c, id) => ctrlOf(c).ctx.removeBookmark(id),

    'history:list': (c, q) => {
      const all = ctrlOf(c).ctx.history.data
      const needle = q?.trim().toLowerCase()
      const rows = needle ? all.filter((h) => h.title.toLowerCase().includes(needle) || h.url.toLowerCase().includes(needle)) : all
      return rows.slice(0, 500)
    },
    'history:remove': (c, id) => {
      const ctx = ctrlOf(c).ctx
      ctx.history.data = ctx.history.data.filter((h) => h.id !== id)
      ctx.history.save()
      broadcast('history')
    },
    'history:clear': async (c) => ctrlOf(c).ctx.clearData({ history: true, cache: false, cookies: false, downloads: false }),

    'downloads:list': (c) => ctrlOf(c).ctx.downloads.data,
    'downloads:pause': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'pause'),
    'downloads:resume': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'resume'),
    'downloads:cancel': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'cancel'),
    'downloads:open': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'open'),
    'downloads:show': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'show'),
    'downloads:remove': (c, id) => ctrlOf(c).ctx.downloadAction(id, 'remove'),
    'downloads:clear': (c) => ctrlOf(c).ctx.clearDownloads(),

    'settings:get': () => getSettings(),
    'settings:set': (_c, patch) => {
      const next = updateSettings(patch)
      if (patch.adblockLists) void adblock.load()
      return next
    },
    'profiles:list': (c) => ({ profiles: listProfiles(), currentId: ctrlOf(c).ctx.id }),
    'profiles:create': (_c, name, color) => createProfile(String(name), String(color)),
    'profiles:update': (_c, id, patch) => updateProfile(id, patch),
    'profiles:delete': async (_c, id) => {
      if ([...controllers].some((w) => w.ctx.id === id)) throw new Error('Close all windows using this profile first')
      await deleteProfile(id)
    },
    'profiles:open': (_c, id) => void openBrowserWindow({ profileId: id }),
    'data:clear': (c, opts) => ctrlOf(c).ctx.clearData(opts),

    'adblock:status': () => adblock.status(),
    'adblock:refresh': () => adblock.load(true),

    'pin:status': () => pinStatus(),
    'pin:set': (c, newPin, currentPin) => {
      // from the lock screen a PIN may only be created during first-run setup
      if (c.kind === 'lock' && !pinStatus().needsSetup) throw new Error('Not allowed')
      const r = setPin(String(newPin), currentPin)
      // on the lock screen the recovery code must be shown before we let the user in
      if (r.ok && c.kind === 'lock') pendingUnlock = true
      return r
    },
    'pin:disable': (_c, current) => disablePin(String(current)),
    'pin:verify': (_c, pin) => {
      const r = verifyPin(String(pin))
      if (r.ok) hooks.onUnlock()
      return r
    },
    'pin:recover': (_c, code, newPin) => {
      const r = recoverPin(String(code), String(newPin))
      if (r.ok) pendingUnlock = true
      return r
    },
    'pin:newRecovery': (_c, pin) => regenerateRecovery(String(pin)),
    'pin:continue': () => {
      if (!pendingUnlock) throw new Error('Not allowed')
      pendingUnlock = false
      hooks.onUnlock()
    },
    'pin:skipSetup': () => {
      if (!pinStatus().needsSetup) throw new Error('Not allowed')
      skipPinSetup()
      hooks.onUnlock()
    },
    'pin:quit': () => app.quit()
  }

  for (const channel of Object.keys(handlers) as (keyof InvokeApi)[]) {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      const caller = identify(e)
      const need = access[channel]
      const ok =
        need === 'window+lock'
          ? true
          : need === 'lock'
            ? caller.kind === 'lock'
            : need === 'chrome'
              ? caller.kind === 'chrome'
              : caller.kind !== 'lock'
      if (!ok) throw new Error(`Not allowed: ${channel}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (handlers[channel] as any)(caller, ...args)
    })
  }
}
