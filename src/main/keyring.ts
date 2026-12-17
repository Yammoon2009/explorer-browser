import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { JsonStore, setDataKey } from './store'
import { normalizeCode } from './pin'
import { needsUpgrade, openWrap, sealWrap, unwrapKey, wrapKey, type StoredWrap, type Wrap } from './wrap'

/**
 * Master key for encrypting profile data at rest (history, bookmarks, downloads list, session).
 * A random key is wrapped under the PIN and under the recovery code, so a PIN change or a forgot-PIN reset
 * re-wraps 32 bytes instead of re-encrypting data. The key only lives in memory. Without a PIN lock there is
 * no key and the files stay plain JSON.
 */
interface KeyringFile {
  pin: StoredWrap | null
  recovery: Wrap | null
}

let file: JsonStore<KeyringFile> | null = null
const ring = (): JsonStore<KeyringFile> => (file ??= new JsonStore<KeyringFile>(path.join(app.getPath('userData'), 'keyring.json'), { pin: null, recovery: null }))

let mk: Buffer | null = null

const dataKey = (key: Buffer): Buffer => crypto.createHmac('sha256', key).update('explorer-data-v1').digest()

function activate(key: Buffer): void {
  mk = key
  setDataKey(dataKey(key))
}

export const keyringActive = (): boolean => mk !== null

/** A 32-byte key for one purpose, derived from the master key. Null until the PIN has unlocked the keyring. */
export function deriveKey(label: string): Buffer | null {
  return mk ? crypto.createHmac('sha256', mk).update(label).digest() : null
}

/** After a PIN was verified: unwrap the key (or, on first use after an upgrade, create one) and start encrypting. */
export function unlockWithPin(pin: string): boolean {
  const stored = ring().data.pin
  if (stored) {
    const w = openWrap(stored)
    const key = w ? unwrapKey(pin, w) : null
    if (!key) return false
    if (w && needsUpgrade(stored)) {
      ring().data.pin = sealWrap(w)
      ring().flush()
    }
    activate(key)
    return true
  }
  const key = crypto.randomBytes(32)
  ring().data = { pin: sealWrap(wrapKey(pin, key)), recovery: null }
  ring().flush()
  activate(key)
  return true
}

/** A PIN was created or changed. `code` is present when a new recovery code was issued. */
export function onPinSet(newPin: string, code?: string): void {
  if (mk) {
    ring().data.pin = sealWrap(wrapKey(newPin, mk))
    if (code) ring().data.recovery = wrapKey(normalizeCode(code), mk)
    ring().flush()
    return
  }
  const key = crypto.randomBytes(32)
  ring().data = { pin: sealWrap(wrapKey(newPin, key)), recovery: code ? wrapKey(normalizeCode(code), key) : null }
  ring().flush()
  activate(key)
}

export function onNewRecovery(code: string): void {
  if (!mk) return
  ring().data.recovery = wrapKey(normalizeCode(code), mk)
  ring().flush()
}

export function peekRecovery(code: string): Buffer | null {
  const w = ring().data.recovery
  return w ? unwrapKey(normalizeCode(code), w) : null
}

/**
 * Forgot-PIN reset. `old` is the key recovered with the code, or null if this PIN's key was never backed by a
 * recovery code (then a new key is made and files encrypted under the lost one are set aside as unreadable).
 */
export function onRecovered(old: Buffer | null, newPin: string, newCode: string): void {
  const key = old ?? crypto.randomBytes(32)
  ring().data = { pin: sealWrap(wrapKey(newPin, key)), recovery: wrapKey(normalizeCode(newCode), key) }
  ring().flush()
  activate(key)
}

/** PIN lock turned off: write everything back as plain JSON and forget the key. */
export function dropKeyring(): void {
  setDataKey(null)
  mk = null
  ring().data = { pin: null, recovery: null }
  try {
    fs.rmSync(path.join(app.getPath('userData'), 'keyring.json'), { force: true })
  } catch {
    /* ignore */
  }
}
