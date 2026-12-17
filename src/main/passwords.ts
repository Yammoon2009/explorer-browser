import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app, clipboard, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { generatePassword } from '../core/passwords/generator'
import { parseOrigin, siteOf, validRpId } from '../core/passwords/match'
import { PasswordVault, VaultUnreadableError, type VaultStorage } from '../core/passwords/vault'
import type { PasswordsList, PasswordsStatus, PmAnswer, PmPrompt } from '../shared/types'
import { broadcast, getSettings } from './data'
import { deriveKey, keyringActive } from './keyring'
import { verifyPin } from './pin'
import { listProfiles } from './profiles'
import { controllerForWebContents, type BrowserWindowController } from './window'

/**
 * Browser side of the password manager. The crypto and the data model live in src/core/passwords; this file adds
 * what only the browser knows about: one vault per profile, the PIN that guards secrets, the prompts shown in the
 * browser chrome, and the narrow set of calls a web page's preload may make.
 *
 * Trust rules:
 *  - A page never names its own origin. Every call from a page is judged by `senderFrame.url`, which the browser
 *    process supplies, and only for top-level http(s) frames.
 *  - Pages can ask "what logins exist for me" (usernames only), "fill this one" (after a click on our own
 *    dropdown), "I submitted this" and the two WebAuthn calls. They can never list, reveal or export anything.
 *  - Viewing, copying, exporting and approving a passkey need the PIN entered within the last 5 idle minutes.
 */

const IDLE_MS = 5 * 60 * 1000
const CLIPBOARD_CLEAR_MS = 30 * 1000
const PROMPT_TTL_MS = 2 * 60 * 1000
const KEY_LABEL = 'explorer-passwords-v1:'

// ───────────────────────── vaults ─────────────────────────

const vaults = new Map<string, PasswordVault>()
const fileFor = (profileId: string): string => path.join(app.getPath('userData'), 'profiles', profileId, 'passwords.vault')

function storageFor(profileId: string): VaultStorage {
  const file = fileFor(profileId)
  return {
    read: () => {
      try {
        return fs.readFileSync(file)
      } catch {
        return null
      }
    },
    write: (data) => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = file + '.tmp'
      fs.writeFileSync(tmp, data, { mode: 0o600 })
      fs.renameSync(tmp, file)
    }
  }
}

export const passwordsAvailable = (): boolean => keyringActive()

/** The vault for a profile, or null while the PIN keyring is not unlocked. */
function vaultFor(profileId: string): PasswordVault | null {
  const cached = vaults.get(profileId)
  if (cached) return cached
  const key = deriveKey(KEY_LABEL + profileId)
  if (!key) return null
  let vault: PasswordVault
  try {
    vault = new PasswordVault(storageFor(profileId), key)
  } catch (err) {
    if (!(err instanceof VaultUnreadableError)) throw err
    // e.g. the PIN was recovered without a backed-up key: keep the old file aside, never overwrite it
    try {
      fs.renameSync(fileFor(profileId), `${fileFor(profileId)}.unreadable-${Date.now()}`)
    } catch {
      /* ignore */
    }
    vault = new PasswordVault(storageFor(profileId), key)
  } finally {
    key.fill(0)
  }
  vaults.set(profileId, vault)
  return vault
}

/** Drop every in-memory key (the PIN lock was turned off). */
export function forgetPasswordVaults(): void {
  for (const v of vaults.values()) v.lock()
  vaults.clear()
}

/** Logins + passkeys across all profiles. The PIN cannot be turned off while this is above zero. */
export function passwordsTotal(): number {
  let n = 0
  for (const p of listProfiles()) {
    if (!fs.existsSync(fileFor(p.id))) continue
    const v = vaultFor(p.id)
    n += v ? v.listLogins().length + v.listPasskeys().length : 1
  }
  return n
}

// ───────────────────────── PIN window ─────────────────────────

let accessUntil = 0
const hasAccess = (): boolean => Date.now() < accessUntil
const touch = (): void => {
  if (hasAccess()) accessUntil = Date.now() + IDLE_MS
}

function reauth(pin: string): { ok: boolean; error?: string; locked?: number } {
  const r = verifyPin(String(pin ?? ''))
  if (!r.ok) return { ok: false, error: r.locked ? `Too many attempts. Try again in ${r.locked}s` : (r.error ?? 'Incorrect PIN'), locked: r.locked }
  accessUntil = Date.now() + IDLE_MS
  broadcast('passwords')
  return { ok: true }
}

function requireAccess(): void {
  if (!hasAccess()) throw new Error('Enter your PIN to continue')
  touch()
}

// ───────────────────────── prompts (shown in the browser chrome) ─────────────────────────

interface Pending {
  id: string
  ctrl: BrowserWindowController
  shape: PmPrompt
  /** runs when the user approves; for passkeys it produces the page's answer */
  approve: (answer: PmAnswer) => void
  deny: () => void
  timer: NodeJS.Timeout
  cleanup?: () => void
}

const pending = new Map<string, Pending>() // by window (ctrl) id key

const keyOf = (ctrl: BrowserWindowController): string => String(ctrl.chrome.webContents.id)

function show(ctrl: BrowserWindowController, p: Pending | null): void {
  if (ctrl.chrome.webContents.isDestroyed()) return
  ctrl.chrome.webContents.send('pm:prompt', p ? p.shape : null)
  // a passkey approval takes a PIN, so the typing focus has to move from the page to the bar
  if (p && p.shape.kind !== 'save' && p.shape.kind !== 'update') ctrl.chrome.webContents.focus()
}

function finish(p: Pending, send = true): void {
  clearTimeout(p.timer)
  p.cleanup?.()
  if (pending.get(keyOf(p.ctrl)) === p) pending.delete(keyOf(p.ctrl))
  if (send) show(p.ctrl, null)
}

function openPrompt(ctrl: BrowserWindowController, build: (id: string) => Omit<Pending, 'id' | 'ctrl' | 'timer'>): Pending {
  const old = pending.get(keyOf(ctrl))
  if (old) {
    finish(old, false)
    old.deny()
  }
  const id = crypto.randomUUID()
  const p = { id, ctrl, ...build(id) } as Pending
  p.timer = setTimeout(() => {
    finish(p)
    p.deny()
  }, PROMPT_TTL_MS)
  pending.set(keyOf(ctrl), p)
  show(ctrl, p)
  return p
}

// ───────────────────────── web page calls ─────────────────────────

interface WebCaller {
  ctrl: BrowserWindowController
  vault: PasswordVault
  url: string
  host: string
  origin: string
  wc: WebContents
}

/** Who is calling from a web page? Null unless it is a top-level http(s) page in a normal (non-private) window with a vault. */
function webCaller(e: IpcMainInvokeEvent): WebCaller | null {
  const frame = e.senderFrame
  if (!frame || frame.parent) return null
  const o = parseOrigin(frame.url)
  if (!o) return null
  const ctrl = controllerForWebContents(e.sender.id)
  if (!ctrl || ctrl.chrome.webContents.id === e.sender.id || ctrl.ctx.incognito) return null
  const vault = vaultFor(ctrl.ctx.id)
  if (!vault) return null
  return { ctrl, vault, url: frame.url, host: o.host, origin: o.origin, wc: e.sender }
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const isB64u = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9_-]*$/.test(v)

export interface WebStatus {
  autofill: boolean
  accounts: { id: string; username: string; name: string }[]
  /** the username typed on the previous step of a two-step login on this site, if any */
  hint: string
}

/**
 * Two-step logins (username on one page, password on the next): the username typed on step one is remembered here,
 * per tab and per site, for a few minutes. It lives in the main process so the page itself never stores it.
 */
const STASH_MS = 3 * 60 * 1000
const stash = new Map<number, { site: string; username: string; at: number }>()
function stashed(wcId: number, url: string): string {
  const s = stash.get(wcId)
  if (!s) return ''
  if (Date.now() - s.at > STASH_MS || s.site !== siteOf(url)) {
    stash.delete(wcId)
    return ''
  }
  return s.username
}

type PkResult = { ok: true; data: Record<string, unknown> } | { ok: false; error: 'NotAllowedError' | 'NotSupportedError' | 'InvalidStateError' | 'SecurityError' | 'TypeError' | 'UseSystem' }
const fail = (error: Extract<PkResult, { ok: false }>['error']): PkResult => ({ ok: false, error })

/** Cancel a pending passkey prompt if its page goes away or navigates, so the page's promise never hangs. */
function bindToPage(p: Pending, wc: WebContents): void {
  const cancel = (): void => {
    finish(p)
    p.deny()
  }
  const onNav = (d: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (d.isMainFrame && !d.isSameDocument) cancel()
  }
  wc.once('destroyed', cancel)
  wc.on('did-start-navigation', onNav)
  p.cleanup = () => {
    wc.removeListener('destroyed', cancel)
    if (!wc.isDestroyed()) wc.removeListener('did-start-navigation', onNav)
  }
}

export function registerPasswordWebIpc(): void {
  ipcMain.handle('pmweb:query', (e): WebStatus => {
    const c = webCaller(e)
    if (!c || !getSettings().passwordsAutofill) return { autofill: false, accounts: [], hint: '' }
    return { autofill: true, accounts: c.vault.loginsFor(c.url).map((l) => ({ id: l.id, username: l.username, name: l.name })), hint: stashed(c.wc.id, c.url) }
  })

  // a strong password for a sign-up form. Nothing is stored: it only becomes a login if the form is submitted and the user saves it.
  ipcMain.handle('pmweb:generate', (e): string | null => {
    const c = webCaller(e)
    return c && getSettings().passwordsAutofill ? generatePassword({ length: 20 }) : null
  })

  ipcMain.handle('pmweb:stash', (e, username: unknown) => {
    const c = webCaller(e)
    const site = c ? siteOf(c.url) : null
    if (!c || !site || !getSettings().passwordsAutofill) return
    const name = str(username, 500).trim()
    if (!name) return
    if (!stash.has(c.wc.id)) c.wc.once('destroyed', () => stash.delete(c.wc.id))
    stash.set(c.wc.id, { site, username: name, at: Date.now() })
  })

  ipcMain.handle('pmweb:fill', (e, id: unknown) => {
    const c = webCaller(e)
    if (!c || !getSettings().passwordsAutofill || typeof id !== 'string') return null
    // the id must be one of the logins that fit THIS page; a page cannot ask for another site's secret
    if (!c.vault.loginsFor(c.url).some((l) => l.id === id)) return null
    const secret = c.vault.getPassword(id)
    if (secret) c.vault.markUsed(id)
    return secret
  })

  ipcMain.handle('pmweb:submit', (e, raw: unknown) => {
    const c = webCaller(e)
    if (!c || !getSettings().passwordsOffer || !raw || typeof raw !== 'object') return
    // on the password step of a two-step login the page has no username field: use the one from step one
    const username = str((raw as { username?: unknown }).username, 500) || stashed(c.wc.id, c.url)
    const password = str((raw as { password?: unknown }).password, 2000)
    const verdict = c.vault.classifySubmission(c.url, username, password)
    if (verdict.action !== 'new' && verdict.action !== 'update') return
    const kind = verdict.action === 'new' ? 'save' : 'update'
    const existingId = verdict.existingId
    openPrompt(c.ctrl, (id) => ({
      shape: { id, kind, host: c.host, username },
      approve: (a) => {
        if (a.action === 'save') {
          if (kind === 'update' && existingId) c.vault.updateLogin(existingId, { password })
          else c.vault.addLogin({ url: c.url, username, password })
        } else if (a.action === 'never') c.vault.addNeverSave(c.url)
        broadcast('passwords')
      },
      deny: () => undefined
    }))
  })

  ipcMain.handle('pmweb:passkey:caps', (e) => {
    const c = webCaller(e)
    return !!c && getSettings().passkeysEnabled
  })

  ipcMain.handle('pmweb:passkey:create', (e, raw: unknown): Promise<PkResult> | PkResult => {
    const c = webCaller(e)
    if (!c || !getSettings().passkeysEnabled) return fail('NotAllowedError')
    const o = (raw ?? {}) as Record<string, unknown>
    const rp = (o.rp ?? {}) as Record<string, unknown>
    const user = (o.user ?? {}) as Record<string, unknown>
    const rpId = str(rp.id, 255).toLowerCase() || c.host
    if (!validRpId(c.url, rpId)) return fail('SecurityError')
    if (!isB64u(o.challenge, 1400) || !o.challenge || !isB64u(user.id, 120) || !user.id) return fail('TypeError')
    // this authenticator only does ES256 (-7)
    const algs = Array.isArray(o.algs) ? (o.algs as unknown[]) : []
    if (algs.length && !algs.includes(-7)) return fail('NotSupportedError')
    const exclude = Array.isArray(o.exclude) ? (o.exclude as unknown[]).filter((x): x is string => isB64u(x, 1400)) : []
    if (exclude.length && c.vault.hasCredentialId(rpId, exclude)) return fail('InvalidStateError')
    const userName = str(user.name, 200) || 'Passkey'
    const displayName = str(user.displayName, 200) || userName
    const rpName = str(rp.name, 200) || rpId
    const challenge = o.challenge
    const userId = user.id

    return new Promise<PkResult>((resolve) => {
      const p = openPrompt(c.ctrl, (id) => ({
        shape: { id, kind: 'passkey-create', host: rpId, rpName, userName, suggestions: [...new Set(c.vault.loginsFor(c.url).map((l) => l.username).filter(Boolean))].slice(0, 8), needsPin: !hasAccess() },
        approve: (a) => {
          if (a.action === 'other') return resolve(fail('UseSystem'))
          const label = str(a.accountName, 200).trim() || userName
          try {
            const made = c.vault.createPasskey({ rpId, rpName, origin: c.origin, challenge, user: { id: userId, name: label, displayName: label === userName ? displayName : label } })
            broadcast('passwords')
            resolve({
              ok: true,
              data: {
                id: made.credentialId,
                clientDataJSON: made.clientDataJSON,
                attestationObject: made.attestationObject,
                authenticatorData: made.authenticatorData,
                publicKey: made.publicKeySpki
              }
            })
          } catch {
            resolve(fail('NotAllowedError'))
          }
        },
        deny: () => resolve(fail('NotAllowedError'))
      }))
      bindToPage(p, c.wc)
    })
  })

  ipcMain.handle('pmweb:passkey:get', (e, raw: unknown): Promise<PkResult> | PkResult => {
    const c = webCaller(e)
    if (!c || !getSettings().passkeysEnabled) return fail('NotAllowedError')
    const o = (raw ?? {}) as Record<string, unknown>
    const rpId = str(o.rpId, 255).toLowerCase() || c.host
    if (!validRpId(c.url, rpId)) return fail('SecurityError')
    if (!isB64u(o.challenge, 1400) || !o.challenge) return fail('TypeError')
    const allow = Array.isArray(o.allow) ? (o.allow as unknown[]).filter((x): x is string => isB64u(x, 1400)) : []
    const accounts = c.vault.passkeysFor(rpId, allow)
    // nothing saved here: let the system's own passkey / security key / QR dialog handle it
    if (!accounts.length) return fail('UseSystem')
    const challenge = o.challenge

    return new Promise<PkResult>((resolve) => {
      const p = openPrompt(c.ctrl, (id) => ({
        shape: { id, kind: 'passkey-get', host: rpId, accounts: accounts.map((a) => ({ id: a.id, userName: a.userName, displayName: a.displayName })), needsPin: !hasAccess() },
        approve: (a) => {
          if (a.action === 'other') return resolve(fail('UseSystem'))
          const pick = accounts.find((x) => x.id === a.accountId) ?? accounts[0]
          const r = c.vault.assertPasskey(pick.id, { origin: c.origin, challenge })
          if (!r) return resolve(fail('NotAllowedError'))
          broadcast('passwords')
          resolve({ ok: true, data: { id: r.credentialId, clientDataJSON: r.clientDataJSON, authenticatorData: r.authenticatorData, signature: r.signature, userHandle: r.userHandle } })
        },
        deny: () => resolve(fail('NotAllowedError'))
      }))
      bindToPage(p, c.wc)
    })
  })
}

// ───────────────────────── calls from our own UI ─────────────────────────

type Caller = BrowserWindowController

function vaultOf(c: Caller): PasswordVault {
  if (c.ctx.incognito) throw new Error('Passwords are not available in private windows')
  const v = vaultFor(c.ctx.id)
  if (!v) throw new Error('Turn on the PIN lock to use the password manager')
  return v
}

export const passwordsApi = {
  status(c: Caller): PasswordsStatus {
    return { available: passwordsAvailable(), unlocked: hasAccess(), incognito: c.ctx.incognito }
  },
  unlock: (pin: string) => reauth(pin),
  lock(): void {
    accessUntil = 0
    broadcast('passwords')
  },
  list(c: Caller): PasswordsList {
    if (c.ctx.incognito || !passwordsAvailable()) return { logins: [], passkeys: [], neverSave: [] }
    const v = vaultOf(c)
    return { logins: v.listLogins(), passkeys: v.listPasskeys(), neverSave: v.neverSave() }
  },
  reveal(c: Caller, id: string): string {
    requireAccess()
    const s = vaultOf(c).getPassword(String(id))
    if (!s) throw new Error('Not found')
    return s.password
  },
  copy(c: Caller, id: string): void {
    requireAccess()
    const s = vaultOf(c).getPassword(String(id))
    if (!s) throw new Error('Not found')
    clipboard.writeText(s.password)
    const pw = s.password
    // clear it later, but only if the user has not copied something else since
    setTimeout(() => {
      void Promise.resolve(clipboard.readText()).then((now) => {
        if (now === pw) clipboard.clear()
      })
    }, CLIPBOARD_CLEAR_MS).unref()
  },
  /** The username is not a secret, so no PIN. It only goes to the clipboard from here (the page may not have clipboard access). */
  copyUsername(c: Caller, id: string): void {
    const l = vaultOf(c).listLogins().find((x) => x.id === String(id))
    if (!l) throw new Error('Not found')
    clipboard.writeText(l.username)
  },
  add(c: Caller, input: { url: string; username: string; password: string; name?: string; note?: string }): void {
    vaultOf(c).addLogin({ url: String(input.url).includes('://') ? String(input.url) : `https://${input.url}`, username: str(input.username, 500), password: str(input.password, 2000), name: str(input.name, 100), note: str(input.note, 5000) })
    broadcast('passwords')
  },
  update(c: Caller, id: string, patch: { url?: string; username?: string; password?: string; name?: string; note?: string }): void {
    // changing a secret is as sensitive as reading it: someone at an unlocked PC must not swap passwords silently
    if (patch.password !== undefined || patch.url !== undefined) requireAccess()
    const next = { ...patch }
    if (next.url !== undefined && !next.url.includes('://')) next.url = `https://${next.url}`
    vaultOf(c).updateLogin(String(id), next)
    broadcast('passwords')
  },
  remove(c: Caller, id: string): void {
    vaultOf(c).removeLogin(String(id))
    broadcast('passwords')
  },
  generate: (opts?: { length?: number; symbols?: boolean; readable?: boolean }): string => generatePassword(opts ?? {}),
  async import(c: Caller): Promise<{ added: number; skipped: number } | null> {
    const v = vaultOf(c)
    const pick = await dialog.showOpenDialog(c.win, { title: 'Import passwords (CSV)', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] })
    if (pick.canceled || !pick.filePaths[0]) return null
    const stat = fs.statSync(pick.filePaths[0])
    if (stat.size > 20 * 1024 * 1024) throw new Error('That file is too large')
    const r = v.importCsv(fs.readFileSync(pick.filePaths[0], 'utf8'))
    broadcast('passwords')
    return r
  },
  async export(c: Caller): Promise<boolean> {
    requireAccess()
    const v = vaultOf(c)
    const pick = await dialog.showSaveDialog(c.win, { title: 'Export passwords (plain text!)', defaultPath: 'passwords.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] })
    if (pick.canceled || !pick.filePath) return false
    fs.writeFileSync(pick.filePath, v.exportCsv(), { mode: 0o600 })
    return true
  },
  removeNeverSave(c: Caller, site: string): void {
    vaultOf(c).removeNeverSave(String(site))
    broadcast('passwords')
  },
  removePasskey(c: Caller, id: string): void {
    vaultOf(c).removePasskey(String(id))
    broadcast('passwords')
  },
  audit(c: Caller): Record<string, ('weak' | 'reused')[]> {
    return vaultOf(c).audit()
  },
  currentPrompt(c: Caller): PmPrompt | null {
    return pending.get(keyOf(c))?.shape ?? null
  },
  respond(c: Caller, id: string, answer: PmAnswer): { ok: boolean; error?: string; locked?: number } {
    const p = pending.get(keyOf(c))
    if (!p || p.id !== id) return { ok: false, error: 'This request has expired' }
    const a = answer ?? ({ action: 'dismiss' } as PmAnswer)
    const passkey = p.shape.kind === 'passkey-create' || p.shape.kind === 'passkey-get'
    if (passkey && a.action === 'allow') {
      if (!hasAccess()) {
        const r = reauth(String(a.pin ?? ''))
        if (!r.ok) return r
      } else touch()
    }
    finish(p)
    if (a.action === 'deny' || a.action === 'dismiss') p.deny()
    else p.approve(a)
    return { ok: true }
  }
}
