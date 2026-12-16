import crypto from 'crypto'
import { safeStorage } from 'electron'

/** A 32-byte key encrypted (AES-256-GCM) under a key derived from a secret (PIN or recovery code) with scrypt. */
export interface Wrap {
  salt: string
  iv: string
  tag: string
  ct: string
}

const scrypt = (secret: string, salt: Buffer): Buffer => crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 })

export function wrapKey(secret: string, key: Buffer): Wrap {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', scrypt(secret, salt), iv)
  const ct = Buffer.concat([c.update(key), c.final()])
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') }
}

export function unwrapKey(secret: string, w: Wrap): Buffer | null {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', scrypt(secret, Buffer.from(w.salt, 'hex')), Buffer.from(w.iv, 'hex'))
    d.setAuthTag(Buffer.from(w.tag, 'hex'))
    const key = Buffer.concat([d.update(Buffer.from(w.ct, 'hex')), d.final()])
    return key.length === 32 ? key : null
  } catch {
    return null
  }
}

/** A PIN wrap as stored on disk: plain, or additionally encrypted to the current Windows account (DPAPI). */
export type StoredWrap = Wrap | { os: string }

const osAvailable = (): boolean => {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/**
 * Locks a PIN wrap to this Windows account. A copy of the files on another machine or account cannot even be
 * attempted offline, so a short PIN is no longer guessable at CPU speed. Falls back to plain if unavailable.
 */
export function sealWrap(w: Wrap): StoredWrap {
  if (!osAvailable()) return w
  try {
    return { os: safeStorage.encryptString(JSON.stringify(w)).toString('base64') }
  } catch {
    return w
  }
}

export function openWrap(s: StoredWrap | null): Wrap | null {
  if (!s) return null
  if (!('os' in s)) return s
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(s.os, 'base64'))) as Wrap
  } catch {
    return null
  }
}

/** True when a stored wrap could be OS-bound but is not yet. */
export const needsUpgrade = (s: StoredWrap | null): boolean => !!s && !('os' in s) && osAvailable()
