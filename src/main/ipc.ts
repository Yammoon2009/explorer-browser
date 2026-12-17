import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { InvokeApi } from '../shared/api'
import { adblock } from './adblock'
import { broadcast, getSettings, updateSettings } from './data'
import { disablePin, pinStatus, recoverPin, regenerateRecovery, setPin, skipPinSetup, verifyPin } from './pin'
import { createProfile, deleteProfile, listProfiles, updateProfile } from './profiles'
import { controllerForWebContents, controllers, openBrowserWindow, type BrowserWindowController } from './window'
import { isInternalUrl } from './urls'
import * as keyring from './keyring'
import * as updater from './updater'
import { forgetPasswordVaults, passwordsApi, passwordsTotal, registerPasswordWebIpc } from './passwords'
import fs from 'fs'
import {
  addFile,
  cleanTemp,
  cleanTempSync,
  createVault,
  destroyVault,
  exportItem,
  itemName,
  listItems,
  lockVault,
  openItem,
  peekRecovery,
  removeItem,
  rewrapAll,
  rewrapPin,
  rewrapRecovery,
  unlockWithPin,
  vaultExists,
  vaultItemCount,
  vaultStatus
} from './vault'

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
  registerPasswordWebIpc()
  // decrypted copies of vault files opened in other apps never outlive the app
  void cleanTemp()
  app.on('will-quit', cleanTempSync)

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
    'updater:status': 'window',
    'updater:check': 'window',
    'updater:download': 'window',
    'updater:install': 'window',
    'vault:status': 'window',
    'vault:create': 'window',
    'vault:unlock': 'window',
    'vault:lock': 'window',
    'vault:list': 'window',
    'vault:addFiles': 'window',
    'vault:addDownload': 'window',
    'vault:open': 'window',
    'vault:export': 'window',
    'vault:remove': 'window',
    'vault:destroy': 'window',
    'pm:status': 'window',
    'pm:unlock': 'window',
    'pm:lock': 'window',
    'pm:list': 'window',
    'pm:reveal': 'window',
    'pm:copy': 'window',
    'pm:copyUsername': 'window',
    'pm:add': 'window',
    'pm:update': 'window',
    'pm:remove': 'window',
    'pm:generate': 'window',
    'pm:import': 'window',
    'pm:export': 'window',
    'pm:neverSave:remove': 'window',
    'pm:passkey:remove': 'window',
    'pm:audit': 'window',
    'pm:prompt:current': 'chrome',
    'pm:prompt:respond': 'chrome',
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
      if (patch.autoUpdate !== undefined) updater.apply()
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

    'updater:status': () => updater.getStatus(),
    'updater:check': () => updater.check(),
    'updater:download': () => updater.download(),
    'updater:install': () => updater.install(),

    'vault:status': () => vaultStatus(),
    'vault:create': (_c, pin) => {
      if (vaultExists()) throw new Error('The vault already exists')
      // the vault key is wrapped by the PIN and by a recovery code, so creating it issues a fresh code
      const r = regenerateRecovery(String(pin))
      if (!r.ok || !r.recoveryCode) return { ok: false, error: r.error ?? 'Incorrect PIN' }
      createVault(String(pin), r.recoveryCode)
      keyring.onNewRecovery(r.recoveryCode)
      broadcast('vault')
      return r
    },
    'vault:unlock': (_c, pin) => {
      const r = verifyPin(String(pin))
      if (!r.ok) return { ok: false, error: r.error, locked: r.locked }
      if (!unlockWithPin(String(pin))) return { ok: false, error: 'The vault could not be opened' }
      return { ok: true }
    },
    'vault:lock': () => {
      lockVault()
      broadcast('vault')
    },
    'vault:list': () => listItems(),
    'vault:addFiles': async (c, deleteOriginals) => {
      const win = ctrlOf(c).win
      const pick = await dialog.showOpenDialog(win, { title: 'Add files to the vault', properties: ['openFile', 'multiSelections'] })
      const failed: string[] = []
      let added = 0
      if (!pick.canceled) {
        for (const file of pick.filePaths) {
          try {
            await addFile(file, !!deleteOriginals)
            added++
          } catch {
            failed.push(file)
          }
        }
      }
      broadcast('vault')
      return { added, failed }
    },
    'vault:addDownload': async (c, id) => {
      const ctx = ctrlOf(c).ctx
      const entry = ctx.downloads.data.find((d) => d.id === id)
      if (!entry || entry.state !== 'completed' || !fs.existsSync(entry.savePath)) return { ok: false, error: 'That file is no longer available' }
      try {
        await addFile(entry.savePath, true)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Could not encrypt the file' }
      }
      ctx.downloadAction(id, 'remove')
      broadcast('vault')
      return { ok: true }
    },
    'vault:open': (_c, id) => openItem(String(id)),
    'vault:export': async (c, id) => {
      const name = itemName(String(id))
      if (!name) throw new Error('File not found')
      const pick = await dialog.showSaveDialog(ctrlOf(c).win, { title: 'Export from vault', defaultPath: name })
      if (pick.canceled || !pick.filePath) return false
      await exportItem(String(id), pick.filePath)
      return true
    },
    'vault:remove': async (_c, id) => {
      await removeItem(String(id))
      broadcast('vault')
    },
    'vault:destroy': async (_c, pin) => {
      const r = verifyPin(String(pin))
      if (!r.ok) return { ok: false, error: r.locked ? `Too many attempts. Try again in ${r.locked}s` : 'Incorrect PIN' }
      await destroyVault()
      broadcast('vault')
      return { ok: true }
    },

    'pm:status': (c) => passwordsApi.status(ctrlOf(c)),
    'pm:unlock': (_c, pin) => passwordsApi.unlock(String(pin)),
    'pm:lock': () => passwordsApi.lock(),
    'pm:list': (c) => passwordsApi.list(ctrlOf(c)),
    'pm:reveal': (c, id) => passwordsApi.reveal(ctrlOf(c), id),
    'pm:copy': (c, id) => passwordsApi.copy(ctrlOf(c), id),
    'pm:copyUsername': (c, id) => passwordsApi.copyUsername(ctrlOf(c), id),
    'pm:add': (c, input) => passwordsApi.add(ctrlOf(c), input),
    'pm:update': (c, id, patch) => passwordsApi.update(ctrlOf(c), id, patch),
    'pm:remove': (c, id) => passwordsApi.remove(ctrlOf(c), id),
    'pm:generate': (_c, opts) => passwordsApi.generate(opts),
    'pm:import': (c) => passwordsApi.import(ctrlOf(c)),
    'pm:export': (c) => passwordsApi.export(ctrlOf(c)),
    'pm:neverSave:remove': (c, site) => passwordsApi.removeNeverSave(ctrlOf(c), site),
    'pm:passkey:remove': (c, id) => passwordsApi.removePasskey(ctrlOf(c), id),
    'pm:audit': (c) => passwordsApi.audit(ctrlOf(c)),
    'pm:prompt:current': (c) => passwordsApi.currentPrompt(ctrlOf(c)),
    'pm:prompt:respond': (c, id, answer) => passwordsApi.respond(ctrlOf(c), id, answer),

    'pin:status': () => pinStatus(),
    'pin:set': (c, newPin, currentPin) => {
      // from the lock screen a PIN may only be created during first-run setup
      if (c.kind === 'lock' && !pinStatus().needsSetup) throw new Error('Not allowed')
      const r = setPin(String(newPin), currentPin)
      // on the lock screen the recovery code must be shown before we let the user in
      if (r.ok && c.kind === 'lock') pendingUnlock = true
      if (r.ok) {
        keyring.onPinSet(String(newPin), r.recoveryCode)
        if (c.kind !== 'lock') {
          rewrapPin(String(newPin))
          if (r.recoveryCode) rewrapRecovery(r.recoveryCode)
        }
      }
      return r
    },
    'pin:disable': async (_c, current) => {
      if (vaultExists() && vaultItemCount() > 0) return { ok: false, error: 'Your download vault still has files in it. Export or delete them first.' }
      if (passwordsTotal() > 0) return { ok: false, error: 'Your saved passwords and passkeys are encrypted with the PIN. Export or delete them first.' }
      const r = disablePin(String(current))
      if (r.ok) {
        forgetPasswordVaults()
        keyring.dropKeyring()
        if (vaultExists()) await destroyVault()
      }
      return r
    },
    'pin:verify': (_c, pin) => {
      const r = verifyPin(String(pin))
      if (r.ok) {
        keyring.unlockWithPin(String(pin))
        if (vaultExists()) unlockWithPin(String(pin))
        hooks.onUnlock()
      }
      return r
    },
    'pin:recover': (_c, code, newPin) => {
      const key = vaultExists() ? peekRecovery(String(code)) : null
      const dataKey = keyring.peekRecovery(String(code))
      const r = recoverPin(String(code), String(newPin))
      if (r.ok) {
        if (key && r.recoveryCode) rewrapAll(key, String(newPin), r.recoveryCode)
        if (r.recoveryCode) keyring.onRecovered(dataKey, String(newPin), r.recoveryCode)
        pendingUnlock = true
      }
      return r
    },
    'pin:newRecovery': (_c, pin) => {
      const r = regenerateRecovery(String(pin))
      if (r.ok && r.recoveryCode) {
        rewrapRecovery(r.recoveryCode)
        keyring.onNewRecovery(r.recoveryCode)
      }
      return r
    },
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
