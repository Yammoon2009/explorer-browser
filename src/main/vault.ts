import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app, shell } from 'electron'
import { JsonStore } from './store'
import { normalizeCode } from './pin'
import { needsUpgrade, openWrap, sealWrap, unwrapKey, wrapKey, type StoredWrap, type Wrap } from './wrap'
import type { VaultItem, VaultStatus } from '../shared/types'

/**
 * PIN-locked download vault.
 *
 * - A random 256-bit master key (VMK) encrypts everything. It is stored twice, wrapped with AES-256-GCM
 *   under a key derived (scrypt) from the PIN and under one derived from the recovery code, so either one
 *   can open the vault and a PIN change only re-wraps 32 bytes.
 * - Each file gets its own key (HMAC of the VMK and the file id) and is stored as 1 MiB AES-256-GCM chunks.
 *   The last chunk is flagged in its AAD so truncation is detected.
 * - File names and sizes live in an encrypted index, so nothing readable is left on disk.
 * - The VMK is only ever held in memory. Access additionally needs a recent PIN entry (idle timeout).
 */

interface Envelope {
  version: 1
  pin: StoredWrap | null
  recovery: Wrap | null
  index: { iv: string; tag: string; ct: string } | null
}

const CHUNK = 1024 * 1024
const MAGIC = Buffer.from('EXV1')
const IDLE_MS = 5 * 60 * 1000

let envelope: JsonStore<Envelope> | null = null
const dir = (): string => path.join(app.getPath('userData'), 'vault')
const tmpDir = (): string => path.join(app.getPath('userData'), 'vault-open')
const env = (): JsonStore<Envelope> => (envelope ??= new JsonStore<Envelope>(path.join(dir(), 'vault.json'), { version: 1, pin: null, recovery: null, index: null }))

let vmk: Buffer | null = null
let items: VaultItem[] = []
let accessUntil = 0

// ── crypto helpers ──
const indexKey = (key: Buffer): Buffer => crypto.createHmac('sha256', key).update('explorer-vault-index').digest()
const fileKey = (key: Buffer, id: string): Buffer => crypto.createHmac('sha256', key).update('explorer-vault-file:' + id).digest()

function saveIndex(): void {
  if (!vmk) return
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', indexKey(vmk), iv)
  const ct = Buffer.concat([c.update(JSON.stringify(items), 'utf8'), c.final()])
  env().data.index = { iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), ct: ct.toString('hex') }
  env().flush()
}

function loadIndex(): void {
  const idx = env().data.index
  items = []
  if (!idx || !vmk) return
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', indexKey(vmk), Buffer.from(idx.iv, 'hex'))
    d.setAuthTag(Buffer.from(idx.tag, 'hex'))
    const json = Buffer.concat([d.update(Buffer.from(idx.ct, 'hex')), d.final()]).toString('utf8')
    const parsed = JSON.parse(json)
    if (Array.isArray(parsed)) items = parsed
  } catch {
    items = []
  }
}

const blobPath = (id: string): string => path.join(dir(), `${id}.bin`)
const validId = (id: string): boolean => /^[0-9a-f]{24}$/.test(id)

// ── streaming file encryption ──
const nonce = (prefix: Buffer, counter: number): Buffer => {
  const n = Buffer.alloc(12)
  prefix.copy(n, 0)
  n.writeBigUInt64BE(BigInt(counter), 4)
  return n
}

async function encryptFile(src: string, dest: string, key: Buffer): Promise<number> {
  const input = await fs.promises.open(src, 'r')
  const out = await fs.promises.open(dest, 'w')
  try {
    const size = (await input.stat()).size
    const chunks = Math.max(1, Math.ceil(size / CHUNK))
    const prefix = crypto.randomBytes(4)
    await out.write(Buffer.concat([MAGIC, prefix]))
    const buf = Buffer.alloc(CHUNK)
    let remaining = size
    for (let i = 0; i < chunks; i++) {
      const want = Math.min(CHUNK, remaining)
      let got = 0
      while (got < want) {
        const { bytesRead } = await input.read(buf, got, want - got, null)
        if (bytesRead === 0) throw new Error('File changed while it was being encrypted')
        got += bytesRead
      }
      remaining -= want
      const c = crypto.createCipheriv('aes-256-gcm', key, nonce(prefix, i))
      c.setAAD(Buffer.from([i === chunks - 1 ? 1 : 0]))
      const ct = Buffer.concat([c.update(buf.subarray(0, want)), c.final()])
      const head = Buffer.alloc(4)
      head.writeUInt32BE(want, 0)
      await out.write(Buffer.concat([head, ct, c.getAuthTag()]))
    }
    await out.sync()
    return size
  } finally {
    await input.close()
    await out.close()
  }
}

async function decryptFile(src: string, dest: string, key: Buffer): Promise<void> {
  const input = await fs.promises.open(src, 'r')
  const out = await fs.promises.open(dest, 'w')
  try {
    const total = (await input.stat()).size
    const head = Buffer.alloc(8)
    await input.read(head, 0, 8, 0)
    if (!head.subarray(0, 4).equals(MAGIC)) throw new Error('Not a vault file')
    const prefix = head.subarray(4, 8)
    let pos = 8
    for (let i = 0; ; i++) {
      if (pos + 4 > total) throw new Error('Vault file is truncated')
      const lenBuf = Buffer.alloc(4)
      await input.read(lenBuf, 0, 4, pos)
      const len = lenBuf.readUInt32BE(0)
      if (len > CHUNK) throw new Error('Vault file is corrupt')
      const end = pos + 4 + len + 16
      if (end > total) throw new Error('Vault file is truncated')
      const body = Buffer.alloc(len + 16)
      await input.read(body, 0, len + 16, pos + 4)
      const last = end === total
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(prefix, i))
      d.setAAD(Buffer.from([last ? 1 : 0]))
      d.setAuthTag(body.subarray(len))
      const plain = Buffer.concat([d.update(body.subarray(0, len)), d.final()])
      await out.write(plain)
      pos = end
      if (last) break
    }
    await out.sync()
  } finally {
    await input.close()
    await out.close()
  }
}

/** Best-effort removal of a plaintext file: overwrite with zeros, then delete. (SSD wear levelling means this is not a guarantee.) */
async function shred(file: string): Promise<void> {
  try {
    const h = await fs.promises.open(file, 'r+')
    try {
      const size = (await h.stat()).size
      const zeros = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)))
      for (let pos = 0; pos < size; pos += zeros.length) await h.write(zeros, 0, Math.min(zeros.length, size - pos), pos)
      await h.sync()
    } finally {
      await h.close()
    }
  } catch {
    /* fall through to a plain delete */
  }
  await fs.promises.rm(file, { force: true })
}

// ── lifecycle / key management ──
export const vaultExists = (): boolean => !!env().data.pin

function requireAccess(): Buffer {
  if (!vmk || Date.now() > accessUntil) throw new Error('The vault is locked')
  accessUntil = Date.now() + IDLE_MS
  return vmk
}

export function vaultStatus(): VaultStatus {
  const exists = vaultExists()
  const unlocked = exists && !!vmk && Date.now() <= accessUntil
  return { exists, unlocked, count: unlocked ? items.length : 0, bytes: unlocked ? items.reduce((n, i) => n + i.size, 0) : 0 }
}

/** Creates the vault. Caller must already have verified the PIN and generated a fresh recovery code. */
export function createVault(pin: string, recoveryCode: string): void {
  if (vaultExists()) throw new Error('The vault already exists')
  const key = crypto.randomBytes(32)
  fs.mkdirSync(dir(), { recursive: true })
  env().data = { version: 1, pin: sealWrap(wrapKey(pin, key)), recovery: wrapKey(normalizeCode(recoveryCode), key), index: null }
  vmk = key
  items = []
  accessUntil = Date.now() + IDLE_MS
  saveIndex()
}

/** Called after a PIN was verified. Loads the key into memory and opens the access window. */
export function unlockWithPin(pin: string): boolean {
  const stored = env().data.pin
  const w = openWrap(stored)
  if (!w) return false
  const key = unwrapKey(pin, w)
  if (!key) return false
  if (needsUpgrade(stored)) {
    env().data.pin = sealWrap(w)
    env().flush()
  }
  vmk = key
  loadIndex()
  accessUntil = Date.now() + IDLE_MS
  return true
}

export function lockVault(): void {
  accessUntil = 0
}

export function peekRecovery(code: string): Buffer | null {
  const w = env().data.recovery
  return w ? unwrapKey(normalizeCode(code), w) : null
}

/** After a forgot-PIN reset: re-wrap the key under the new PIN and new recovery code. */
export function rewrapAll(key: Buffer, newPin: string, newCode: string): void {
  if (!vaultExists()) return
  env().data.pin = sealWrap(wrapKey(newPin, key))
  env().data.recovery = wrapKey(normalizeCode(newCode), key)
  env().flush()
  vmk = key
  loadIndex()
  accessUntil = 0
}

export function rewrapPin(newPin: string): void {
  if (!vaultExists() || !vmk) return
  env().data.pin = sealWrap(wrapKey(newPin, vmk))
  env().flush()
}

export function rewrapRecovery(newCode: string): void {
  if (!vaultExists() || !vmk) return
  env().data.recovery = wrapKey(normalizeCode(newCode), vmk)
  env().flush()
}

export function vaultItemCount(): number {
  return vmk ? items.length : vaultExists() ? 1 : 0
}

export async function destroyVault(): Promise<void> {
  await fs.promises.rm(dir(), { recursive: true, force: true })
  env().data = { version: 1, pin: null, recovery: null, index: null }
  vmk = null
  items = []
  accessUntil = 0
  await cleanTemp()
}

// ── operations ──
export function listItems(): VaultItem[] {
  requireAccess()
  return [...items].sort((a, b) => b.addedAt - a.addedAt)
}

export async function addFile(src: string, deleteOriginal: boolean): Promise<VaultItem> {
  const key = requireAccess()
  const id = crypto.randomBytes(12).toString('hex')
  const dest = blobPath(id)
  try {
    const size = await encryptFile(src, dest, fileKey(key, id))
    const item: VaultItem = { id, name: path.basename(src), size, addedAt: Date.now() }
    items.push(item)
    saveIndex()
    if (deleteOriginal) await shred(src)
    return item
  } catch (err) {
    await fs.promises.rm(dest, { force: true })
    throw err
  }
}

const safeName = (n: string): string => n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'file'

/** Decrypts to a private temp folder and opens it with the default app. The folder is wiped on quit and on next start. */
export async function openItem(id: string): Promise<void> {
  const key = requireAccess()
  const item = items.find((i) => i.id === id)
  if (!item || !validId(id)) throw new Error('File not found')
  const folder = path.join(tmpDir(), crypto.randomBytes(6).toString('hex'))
  await fs.promises.mkdir(folder, { recursive: true })
  const out = path.join(folder, safeName(item.name))
  await decryptFile(blobPath(id), out, fileKey(key, id))
  const err = await shell.openPath(out)
  if (err) throw new Error(err)
}

export async function exportItem(id: string, dest: string): Promise<void> {
  const key = requireAccess()
  const item = items.find((i) => i.id === id)
  if (!item || !validId(id)) throw new Error('File not found')
  await decryptFile(blobPath(id), dest, fileKey(key, id))
}

export function itemName(id: string): string | null {
  return items.find((i) => i.id === id)?.name ?? null
}

export async function removeItem(id: string): Promise<void> {
  requireAccess()
  if (!validId(id)) return
  items = items.filter((i) => i.id !== id)
  saveIndex()
  await shred(blobPath(id))
}

// ── temp cleanup ──
export async function cleanTemp(): Promise<void> {
  try {
    const entries = await fs.promises.readdir(tmpDir(), { withFileTypes: true })
    for (const e of entries) {
      const p = path.join(tmpDir(), e.name)
      if (e.isDirectory()) {
        for (const f of await fs.promises.readdir(p).catch(() => [])) await shred(path.join(p, f))
      }
      await fs.promises.rm(p, { recursive: true, force: true })
    }
  } catch {
    /* nothing to clean */
  }
}

export function cleanTempSync(): void {
  try {
    fs.rmSync(tmpDir(), { recursive: true, force: true })
  } catch {
    /* a file is still open in another app; it is retried on the next start */
  }
}
