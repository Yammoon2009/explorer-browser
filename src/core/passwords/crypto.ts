import crypto from 'crypto'

const MAGIC = Buffer.from('PWV1')
const AAD = Buffer.from('explorer-passwords-v1')

/** AES-256-GCM. File layout: magic(4) | iv(12) | tag(16) | ciphertext. */
export function seal(key: Buffer, plaintext: Buffer): Buffer {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(AAD)
  const ct = Buffer.concat([c.update(plaintext), c.final()])
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct])
}

/** Returns null for a wrong key or any tampering. */
export function unseal(key: Buffer, blob: Buffer): Buffer | null {
  if (blob.length < 33 || !blob.subarray(0, 4).equals(MAGIC)) return null
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16))
    d.setAAD(AAD)
    d.setAuthTag(blob.subarray(16, 32))
    return Buffer.concat([d.update(blob.subarray(32)), d.final()])
  } catch {
    return null
  }
}

/**
 * For a standalone app: turn a master password into the 32-byte vault key. (The browser instead derives its key
 * from the already-unlocked PIN keyring, so it never calls this.) Store the salt next to the vault file.
 */
export function deriveKeyFromPassword(password: string, salt: Buffer): Buffer {
  return crypto.scryptSync(password.normalize('NFKC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 })
}

export const newId = (): string => crypto.randomUUID()
