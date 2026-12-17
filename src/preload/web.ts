import { contextBridge, ipcRenderer, webFrame } from 'electron'

/**
 * Password manager inside ordinary web pages. This runs in the preload's isolated world: it shares the DOM with
 * the page but the page cannot see this code, and the only things it may ask main for are listed in
 * src/main/passwords.ts. Main decides who the page is (it never trusts an origin sent from here).
 */

interface Account {
  id: string
  username: string
  name: string
}
interface WebStatus {
  autofill: boolean
  accounts: Account[]
}

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

// ───────────────────────── form helpers ─────────────────────────

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return false
  const cs = getComputedStyle(el)
  return cs.visibility !== 'hidden' && cs.display !== 'none'
}

const isPassword = (el: unknown): boolean => el instanceof HTMLInputElement && el.type === 'password'
const TEXTISH = new Set(['', 'text', 'email', 'tel', 'url'])

/** The text field just before a password field: that is the username on a login form. */
function usernameFieldFor(pw: HTMLInputElement): HTMLInputElement | null {
  const scope: ParentNode = pw.form ?? document
  let best: HTMLInputElement | null = null
  for (const i of scope.querySelectorAll('input')) {
    if (i === pw || !TEXTISH.has(i.type) || !visible(i)) continue
    if (/one-time-code|cc-/.test(i.autocomplete)) continue
    if (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) best = i
  }
  return best
}

/** The password field a given focused input belongs to (the field itself, or the one after a username field). */
function passwordFieldFor(el: HTMLInputElement): HTMLInputElement | null {
  if (isPassword(el)) return el
  const scope: ParentNode = el.form ?? document
  for (const i of scope.querySelectorAll('input')) {
    if (isPassword(i) && visible(i) && el.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING) return i
  }
  return null
}

const nativeSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

function setValue(el: HTMLInputElement, value: string): void {
  // the native setter plus real events makes React/Vue/Angular-controlled inputs notice the change
  if (nativeSet) nativeSet.call(el, value)
  else el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

// ───────────────────────── suggestion dropdown ─────────────────────────

let host: HTMLElement | null = null
let closeTimer: number | undefined

function closeDropdown(): void {
  host?.remove()
  host = null
  window.removeEventListener('scroll', closeDropdown, true)
  window.removeEventListener('resize', closeDropdown)
}

const STYLE = `
:host{all:initial}
.box{position:fixed;z-index:2147483647;font:13px/1.35 system-ui,'Segoe UI',sans-serif;color:#1f2328;background:#fff;border:1px solid #d0d7de;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.22);padding:4px;min-width:220px;max-width:360px;box-sizing:border-box}
.row{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border:0;background:none;color:inherit;font:inherit;text-align:left;border-radius:7px;cursor:pointer}
.row:hover,.row:focus{background:#eef1f4;outline:none}
.ico{flex:none;width:22px;height:22px;border-radius:50%;background:linear-gradient(135deg,#8b6bff,#5b36f2);color:#fff;display:grid;place-items:center;font-size:12px}
.t{min-width:0}.u{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sub{font-size:11px;color:#656d76}.mono{font-family:Consolas,monospace;font-size:12px}
@media (prefers-color-scheme:dark){.box{color:#e6edf3;background:#1c2128;border-color:#3d444d}.row:hover,.row:focus{background:#2d333b}.sub{color:#9198a1}}
`

interface Row {
  icon: string
  title: string
  sub: string
  mono?: boolean
  run: () => void
}

function showDropdown(anchor: HTMLInputElement, rows: Row[]): void {
  closeDropdown()
  if (!rows.length) return
  host = document.createElement('div')
  const root = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = STYLE
  const box = document.createElement('div')
  box.className = 'box'
  const r = anchor.getBoundingClientRect()
  box.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 240))}px`
  box.style.top = `${Math.min(r.bottom + 4, innerHeight - 60)}px`
  box.style.width = `${Math.max(220, Math.min(r.width, 360))}px`
  for (const row of rows.slice(0, 6)) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'row'
    const ico = document.createElement('span')
    ico.className = 'ico'
    ico.textContent = row.icon
    const t = document.createElement('span')
    t.className = 't'
    const u = document.createElement('div')
    u.className = 'u'
    u.textContent = row.title
    const sub = document.createElement('div')
    sub.className = row.mono ? 'sub mono' : 'sub'
    sub.textContent = row.sub
    t.append(u, sub)
    b.append(ico, t)
    // keep focus in the field, and only a real click (never one a page script made up) may fill
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      closeDropdown()
      row.run()
    })
    box.append(b)
  }
  root.append(style, box)
  document.documentElement.append(host)
  window.addEventListener('scroll', closeDropdown, true)
  window.addEventListener('resize', closeDropdown)
}

const visiblePasswords = (scope: ParentNode): HTMLInputElement[] => [...scope.querySelectorAll<HTMLInputElement>('input[type=password]')].filter(visible)

/** Sign-up / change-password field (as opposed to a login field)? */
function isSignup(pw: HTMLInputElement): boolean {
  if (pw.autocomplete.includes('new-password')) return true
  if (pw.autocomplete.includes('current-password')) return false
  return visiblePasswords(pw.form ?? document).length >= 2
}

/** Does this look like the username/email box of a login (not a search box or a comment field)? */
function looksLikeUsername(el: HTMLInputElement): boolean {
  if (!TEXTISH.has(el.type) || el.readOnly || el.disabled) return false
  if (el.closest('[role=search]') || /search|query|^q$/i.test(el.name + ' ' + el.id)) return false
  if (/username|email/.test(el.autocomplete) || el.type === 'email') return true
  return /user|e-?mail|login|ident|account/i.test([el.name, el.id, el.placeholder, el.getAttribute('aria-label') ?? ''].join(' '))
}

const initial = (s: string): string => (s.trim()[0] ?? '?').toUpperCase()

async function offer(el: HTMLInputElement): Promise<void> {
  const pw = passwordFieldFor(el)

  // sign-up: offer a strong generated password on the password field itself
  if (pw && visible(pw) && isSignup(pw)) {
    if (!isPassword(el)) return
    const generated = await invoke<string | null>('pmweb:generate')
    if (!generated || document.activeElement !== el) return
    showDropdown(el, [
      {
        icon: '★',
        title: 'Use a strong password',
        sub: generated,
        mono: true,
        run: () => {
          // fill this field and the "confirm" field(s) next to it, never a "current password" field
          const scope: ParentNode = el.form ?? document
          for (const f of visiblePasswords(scope)) if (f === el || !f.autocomplete.includes('current-password')) setValue(f, generated)
          el.focus()
        }
      }
    ])
    return
  }

  const loginField = pw && visible(pw) ? pw : null
  const usernameStep = !loginField && looksLikeUsername(el) && visiblePasswords(document).length === 0
  if (!loginField && !usernameStep) return

  const status = await invoke<{ autofill: boolean; accounts: { id: string; username: string; name: string }[]; hint: string }>('pmweb:query')
  if (!status.autofill || document.activeElement !== el) return
  let accounts = status.accounts
  // password step of a two-step login: the username was typed on the previous page, so only that account matters
  const hinted = status.hint ? accounts.filter((a) => a.username === status.hint) : []
  if (loginField && hinted.length) accounts = hinted
  if (usernameStep) accounts = accounts.filter((a, i, all) => a.username && all.findIndex((x) => x.username === a.username) === i)
  if (!accounts.length) return

  showDropdown(
    el,
    accounts.map((account) => ({
      icon: initial(account.username || account.name),
      title: account.username || '(no username)',
      sub: usernameStep ? 'Saved account' : 'Saved password',
      run: () => {
        if (usernameStep) {
          // step one of a two-step login: only the username goes in, no secret is fetched yet
          setValue(el, account.username)
          el.focus()
          return
        }
        void invoke<{ username: string; password: string } | null>('pmweb:fill', account.id).then((secret) => {
          if (!secret || !loginField) return
          const user = isPassword(el) ? usernameFieldFor(el) : el
          if (user && secret.username) setValue(user, secret.username)
          setValue(loginField, secret.password)
          loginField.focus()
        })
      }
    }))
  )
}

// ───────────────────────── "save this password?" ─────────────────────────

interface Candidate {
  username: string
  password: string
  pw: HTMLInputElement
  at: number
  href: string
}
let candidate: Candidate | null = null

function collect(scope: ParentNode): Candidate | null {
  const pws = [...scope.querySelectorAll<HTMLInputElement>('input[type=password]')].filter((i) => i.value)
  if (!pws.length) return null
  // sign-up and change-password forms: prefer the "new password" field, or the repeated pair
  const pw = pws.find((i) => i.autocomplete.includes('new-password')) ?? (pws.length >= 2 && pws[pws.length - 1].value === pws[pws.length - 2].value ? pws[pws.length - 1] : pws[0])
  const user = usernameFieldFor(pw)?.value.trim() ?? ''
  return { username: user, password: pw.value, pw, at: Date.now(), href: location.href }
}

function send(): void {
  if (!candidate) return
  const c = candidate
  candidate = null
  void invoke('pmweb:submit', { username: c.username, password: c.password })
}

/**
 * A login that probably worked: the page navigated away, or the password field disappeared. A failed login keeps
 * its password field on screen, so it is not offered for saving.
 */
function watchCandidate(): void {
  // single-page apps can take a while to answer, so keep watching for 15s; a changed address also counts as success
  const mine = candidate
  const timer = window.setInterval(() => {
    if (candidate !== mine) return clearInterval(timer)
    if (Date.now() - mine!.at > 15000) {
      clearInterval(timer)
      candidate = null
    } else if (!mine!.pw.isConnected || !visible(mine!.pw) || location.href !== mine!.href) {
      clearInterval(timer)
      send()
    }
  }, 400)
}

/** Step one of a two-step login was submitted: remember the username (in the main process) for the password page. */
function stashStep(scope: ParentNode): void {
  if (visiblePasswords(scope).length) return
  const f = [...scope.querySelectorAll<HTMLInputElement>('input')].find((i) => visible(i) && i.value && looksLikeUsername(i))
  if (f) void invoke('pmweb:stash', f.value.trim())
}

function remember(scope: ParentNode): void {
  const c = collect(scope)
  if (!c) return stashStep(scope)
  candidate = c
  watchCandidate()
}

// ───────────────────────── passkeys (WebAuthn) ─────────────────────────

/** Runs in the page's own world, so it must stand alone. It replaces navigator.credentials.create/get for passkeys. */
const PATCH = `(() => {
  const api = window['__NAME__']
  try { delete window['__NAME__'] } catch (e) {}
  if (!api || typeof CredentialsContainer === 'undefined') return
  const enc = (buf) => {
    const b = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    let s = ''
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i])
    return btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
  }
  const dec = (s) => {
    s = s.replace(/-/g, '+').replace(/_/g, '/')
    while (s.length % 4) s += '='
    const bin = atob(s), u = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
    return u.buffer
  }
  const MESSAGES = {
    NotAllowedError: 'The operation either timed out or was not allowed.',
    NotSupportedError: 'No supported algorithm was requested.',
    InvalidStateError: 'The authenticator was previously registered.',
    SecurityError: 'The relying party ID is not valid for this origin.'
  }
  const fail = (e) => e === 'TypeError' ? new TypeError('The request is invalid.') : new DOMException(MESSAGES[e] || 'The operation failed.', e)
  const proto = (obj, name) => { try { if (window[name]) Object.setPrototypeOf(obj, window[name].prototype) } catch (e) {} return obj }
  const def = (obj, props) => { for (const k in props) Object.defineProperty(obj, k, { value: props[k], enumerable: true, writable: false, configurable: true }); return obj }
  const credential = (data, response, json) => proto(def({}, {
    id: data.id, rawId: dec(data.id), type: 'public-key', authenticatorAttachment: 'platform', response,
    getClientExtensionResults: () => ({}),
    toJSON: () => ({ id: data.id, rawId: data.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {}, response: json })
  }), 'PublicKeyCredential')
  const abortPromise = (signal) => new Promise((_, reject) => {
    if (signal) signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
  })
  const origCreate = CredentialsContainer.prototype.create
  const origGet = CredentialsContainer.prototype.get

  const create = async function (options) {
    const pk = options && options.publicKey
    if (!pk) return origCreate.apply(this, arguments)
    if (options.signal && options.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    const sel = pk.authenticatorSelection || {}
    if (sel.authenticatorAttachment === 'cross-platform') return origCreate.apply(this, arguments)
    const r = await Promise.race([
      api.create({
        rp: { id: pk.rp && pk.rp.id, name: pk.rp && pk.rp.name },
        user: { id: pk.user && pk.user.id ? enc(pk.user.id) : '', name: pk.user && pk.user.name, displayName: pk.user && pk.user.displayName },
        challenge: pk.challenge ? enc(pk.challenge) : '',
        algs: (pk.pubKeyCredParams || []).map((p) => p.alg),
        exclude: (pk.excludeCredentials || []).map((c) => enc(c.id))
      }),
      abortPromise(options.signal)
    ])
    if (!r.ok) { if (r.error === 'UseSystem') return origCreate.apply(this, arguments); throw fail(r.error) }
    const d = r.data
    const response = proto(def({}, {
      clientDataJSON: dec(d.clientDataJSON),
      attestationObject: dec(d.attestationObject),
      getTransports: () => ['internal'],
      getAuthenticatorData: () => dec(d.authenticatorData),
      getPublicKey: () => dec(d.publicKey),
      getPublicKeyAlgorithm: () => -7
    }), 'AuthenticatorAttestationResponse')
    return credential(d, response, { clientDataJSON: d.clientDataJSON, attestationObject: d.attestationObject, transports: ['internal'], authenticatorData: d.authenticatorData, publicKey: d.publicKey, publicKeyAlgorithm: -7 })
  }

  const get = async function (options) {
    const pk = options && options.publicKey
    if (!pk) return origGet.apply(this, arguments)
    if (options.signal && options.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    // conditional UI (passkeys inside the username box) is not offered: stay pending, like a browser with no passkeys
    if (options.mediation === 'conditional') return abortPromise(options.signal)
    const r = await Promise.race([
      api.get({
        rpId: pk.rpId,
        challenge: pk.challenge ? enc(pk.challenge) : '',
        allow: (pk.allowCredentials || []).map((c) => enc(c.id))
      }),
      abortPromise(options.signal)
    ])
    if (!r.ok) { if (r.error === 'UseSystem') return origGet.apply(this, arguments); throw fail(r.error) }
    const d = r.data
    const response = proto(def({}, {
      clientDataJSON: dec(d.clientDataJSON),
      authenticatorData: dec(d.authenticatorData),
      signature: dec(d.signature),
      userHandle: d.userHandle ? dec(d.userHandle) : null
    }), 'AuthenticatorAssertionResponse')
    return credential(d, response, { clientDataJSON: d.clientDataJSON, authenticatorData: d.authenticatorData, signature: d.signature, userHandle: d.userHandle })
  }

  Object.defineProperty(CredentialsContainer.prototype, 'create', { value: create, writable: true, configurable: true })
  Object.defineProperty(CredentialsContainer.prototype, 'get', { value: get, writable: true, configurable: true })
  if (window.PublicKeyCredential) {
    const P = window.PublicKeyCredential
    P.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(true)
    P.isConditionalMediationAvailable = () => Promise.resolve(false)
    P.getClientCapabilities = () => Promise.resolve({ userVerifyingPlatformAuthenticator: true, conditionalGet: false, conditionalCreate: false, passkeyPlatformAuthenticator: true, hybridTransport: false, relatedOrigins: false })
  }
})()`

async function installPasskeys(): Promise<void> {
  if (!(await invoke<boolean>('pmweb:passkey:caps'))) return
  const name = '__xpk' + Math.random().toString(36).slice(2)
  contextBridge.exposeInMainWorld(name, {
    create: (o: unknown) => invoke('pmweb:passkey:create', o),
    get: (o: unknown) => invoke('pmweb:passkey:get', o)
  })
  void webFrame.executeJavaScript(PATCH.replace(/__NAME__/g, name))
}

// ───────────────────────── start ─────────────────────────

export function initWebPage(): void {
  if (window.top !== window) return

  const onFocus = (e: Event): void => {
    const el = e.target
    if (!(el instanceof HTMLInputElement) || !e.isTrusted) return
    if (isPassword(el) || (TEXTISH.has(el.type) && (passwordFieldFor(el) || looksLikeUsername(el)))) {
      clearTimeout(closeTimer)
      void offer(el)
    }
  }
  document.addEventListener('focusin', onFocus, true)
  document.addEventListener('click', onFocus, true)
  document.addEventListener('pointerdown', (e) => {
    if (host && e.isTrusted) closeTimer = window.setTimeout(() => !host?.matches(':hover') && closeDropdown(), 0)
  }, true)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDropdown()
    if (e.key === 'Enter' && e.isTrusted && e.target instanceof HTMLInputElement) remember(e.target.form ?? document)
  }, true)
  document.addEventListener('input', closeDropdown, true)

  document.addEventListener('submit', (e) => e.target instanceof HTMLFormElement && remember(e.target), true)
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return
    // buttons inside custom elements and styled divs count too: look through the whole click path
    const path = e.composedPath().filter((n): n is Element => n instanceof Element)
    const btn = path.find((n) => n.matches('button,input[type=submit],input[type=button],[role=button],a,[type=submit]')) ?? path.find((n) => getComputedStyle(n).cursor === 'pointer')
    if (btn) remember(btn.closest('form') ?? document)
  }, true)
  window.addEventListener('pagehide', () => {
    if (candidate && Date.now() - candidate.at < 15000) send()
  })

  void installPasskeys()
}
