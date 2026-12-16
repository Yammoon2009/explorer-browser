import crypto from 'crypto'
import path from 'path'
import { app } from 'electron'
import { JsonStore } from './store'

interface SecurityData {
  setupDone: boolean
  enabled: boolean
  salt: string
  hash: string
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
    fails: 0,
    lockedUntil: 0
  }))

const PIN_RE = /^\d{4,8}$/

function derive(pin: string, salt: string): string {
  return crypto.scryptSync(pin, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex')
}

function matches(pin: string): boolean {
  const d = security().data
  if (!d.enabled) return false
  const a = Buffer.from(derive(pin, d.salt), 'hex')
  const b = Buffer.from(d.hash, 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function pinStatus(): { enabled: boolean; needsSetup: boolean } {
  const d = security().data
  return { enabled: d.enabled, needsSetup: !d.setupDone && !d.enabled }
}

/** Verifies a PIN with brute-force throttling: 5 failures, then an exponentially growing lockout. */
export function verifyPin(pin: string): { ok: boolean; locked?: number; error?: string } {
  const s = security()
  const now = Date.now()
  if (s.data.lockedUntil > now) {
    return { ok: false, locked: Math.ceil((s.data.lockedUntil - now) / 1000), error: 'Too many attempts' }
  }
  if (!s.data.enabled) return { ok: true }
  if (typeof pin === 'string' && matches(pin)) {
    s.data.fails = 0
    s.data.lockedUntil = 0
    s.flush()
    return { ok: true }
  }
  s.data.fails += 1
  let locked: number | undefined
  if (s.data.fails >= 5) {
    const seconds = Math.min(30 * 2 ** (s.data.fails - 5), 3600)
    s.data.lockedUntil = now + seconds * 1000
    locked = seconds
  }
  s.flush()
  return { ok: false, locked, error: 'Incorrect PIN' }
}

export function setPin(newPin: string, currentPin?: string): { ok: boolean; error?: string } {
  const s = security()
  if (!PIN_RE.test(newPin)) return { ok: false, error: 'PIN must be 4 to 8 digits' }
  if (s.data.enabled) {
    const v = verifyPin(currentPin ?? '')
    if (!v.ok) return { ok: false, error: v.locked ? `Too many attempts. Try again in ${v.locked}s` : 'Current PIN is incorrect' }
  }
  const salt = crypto.randomBytes(16).toString('hex')
  s.data = { ...s.data, enabled: true, setupDone: true, salt, hash: derive(newPin, salt), fails: 0, lockedUntil: 0 }
  s.flush()
  return { ok: true }
}

export function disablePin(currentPin: string): { ok: boolean; error?: string } {
  const s = security()
  if (!s.data.enabled) return { ok: true }
  const v = verifyPin(currentPin)
  if (!v.ok) return { ok: false, error: v.locked ? `Too many attempts. Try again in ${v.locked}s` : 'Incorrect PIN' }
  s.data = { ...s.data, enabled: false, salt: '', hash: '', setupDone: true }
  s.flush()
  return { ok: true }
}

export function skipPinSetup(): void {
  const s = security()
  if (s.data.enabled) return
  s.data.setupDone = true
  s.flush()
}
