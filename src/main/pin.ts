import crypto from 'crypto'
import path from 'path'
import { app } from 'electron'
import { JsonStore } from './store'

interface SecurityData {
  setupDone: boolean
  enabled: boolean
  salt: string
  hash: string
  recoverySalt: string
  recoveryHash: string
  fails: number
  lockedUntil: number
}

let store: JsonStore<SecurityData> | null = null
const security = (): JsonStore<SecurityData> =>
  (store ??= new JsonStore<SecurityData>(path.join(app.getPath('userData'), 'security.json'), {
    setupDone: false,
    enabled: false,
    salt: '',
    hash: '',
    recoverySalt: '',
    recoveryHash: '',
    fails: 0,
    lockedUntil: 0
  }))

const PIN_RE = /^\d{4,8}$/
// no 0/O/1/I/L so the code is easy to read back and type
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export interface PinResult {
  ok: boolean
  error?: string
  locked?: number
  /** plaintext recovery code, returned exactly once when it is created */
  recoveryCode?: string
}

function derive(secret: string, salt: string): string {
  return crypto.scryptSync(secret, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex')
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

export const normalizeCode = (code: string): string => String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')

function newRecoveryCode(): string {
  let raw = ''
  for (let i = 0; i < 16; i++) raw += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  return raw.match(/.{4}/g)!.join('-')
}

function storeRecovery(): string {
  const s = security()
  const code = newRecoveryCode()
  const salt = crypto.randomBytes(16).toString('hex')
  s.data.recoverySalt = salt
  s.data.recoveryHash = derive(normalizeCode(code), salt)
  return code
}

export function pinStatus(): { enabled: boolean; needsSetup: boolean; hasRecovery: boolean } {
  const d = security().data
  return { enabled: d.enabled, needsSetup: !d.setupDone && !d.enabled, hasRecovery: d.enabled && !!d.recoveryHash }
}

/** Shared brute-force throttle for PIN and recovery-code attempts: 5 failures, then a growing lockout. */
function lockedFor(): number {
  const left = security().data.lockedUntil - Date.now()
  return left > 0 ? Math.ceil(left / 1000) : 0
}

function registerFailure(): number | undefined {
  const s = security()
  s.data.fails += 1
  let locked: number | undefined
  if (s.data.fails >= 5) {
    const seconds = Math.min(30 * 2 ** (s.data.fails - 5), 3600)
    s.data.lockedUntil = Date.now() + seconds * 1000
    locked = seconds
  }
  s.flush()
  return locked
}

function clearFailures(): void {
  const s = security()
  s.data.fails = 0
  s.data.lockedUntil = 0
}

export function verifyPin(pin: string): PinResult {
  const s = security()
  const wait = lockedFor()
  if (wait) return { ok: false, locked: wait, error: 'Too many attempts' }
  if (!s.data.enabled) return { ok: true }
  if (typeof pin === 'string' && same(derive(pin, s.data.salt), s.data.hash)) {
    clearFailures()
    s.flush()
    return { ok: true }
  }
  return { ok: false, locked: registerFailure(), error: 'Incorrect PIN' }
}

const lockMessage = (r: PinResult, fallback: string): string => (r.locked ? `Too many attempts. Try again in ${r.locked}s` : fallback)

/** Creates a PIN (and a recovery code) or, when one exists, changes it after checking the current PIN. */
export function setPin(newPin: string, currentPin?: string): PinResult {
  const s = security()
  if (!PIN_RE.test(newPin)) return { ok: false, error: 'PIN must be 4 to 8 digits' }
  const changing = s.data.enabled
  if (changing) {
    const v = verifyPin(currentPin ?? '')
    if (!v.ok) return { ok: false, error: lockMessage(v, 'Current PIN is incorrect') }
  }
  const salt = crypto.randomBytes(16).toString('hex')
  s.data = { ...s.data, enabled: true, setupDone: true, salt, hash: derive(newPin, salt) }
  clearFailures()
  // a changed PIN keeps its existing recovery code; a brand-new PIN gets one
  const recoveryCode = changing && s.data.recoveryHash ? undefined : storeRecovery()
  s.flush()
  return { ok: true, recoveryCode }
}

export function disablePin(currentPin: string): PinResult {
  const s = security()
  if (!s.data.enabled) return { ok: true }
  const v = verifyPin(currentPin)
  if (!v.ok) return { ok: false, error: lockMessage(v, 'Incorrect PIN') }
  s.data = { ...s.data, enabled: false, salt: '', hash: '', recoverySalt: '', recoveryHash: '', setupDone: true }
  s.flush()
  return { ok: true }
}

/** Replaces the recovery code (the old one stops working). Requires the current PIN. */
export function regenerateRecovery(currentPin: string): PinResult {
  const s = security()
  if (!s.data.enabled) return { ok: false, error: 'Turn on the PIN lock first' }
  const v = verifyPin(currentPin)
  if (!v.ok) return { ok: false, error: lockMessage(v, 'Incorrect PIN') }
  const recoveryCode = storeRecovery()
  s.flush()
  return { ok: true, recoveryCode }
}

/** Forgot-PIN flow: a valid recovery code sets a new PIN and issues a fresh recovery code. */
export function recoverPin(code: string, newPin: string): PinResult {
  const s = security()
  if (!s.data.enabled || !s.data.recoveryHash) return { ok: false, error: 'No recovery code was set for this PIN' }
  const wait = lockedFor()
  if (wait) return { ok: false, locked: wait, error: `Too many attempts. Try again in ${wait}s` }
  if (!PIN_RE.test(newPin)) return { ok: false, error: 'The new PIN must be 4 to 8 digits' }
  if (!same(derive(normalizeCode(code), s.data.recoverySalt), s.data.recoveryHash)) {
    const locked = registerFailure()
    return { ok: false, locked, error: lockMessage({ ok: false, locked }, 'That recovery code is not correct') }
  }
  const salt = crypto.randomBytes(16).toString('hex')
  s.data = { ...s.data, salt, hash: derive(newPin, salt) }
  clearFailures()
  const recoveryCode = storeRecovery()
  s.flush()
  return { ok: true, recoveryCode }
}

export function skipPinSetup(): void {
  const s = security()
  if (s.data.enabled) return
  s.data.setupDone = true
  s.flush()
}
