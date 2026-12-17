import { b64u, createPasskey, signAssertion, type AssertRequest, type AssertResult, type CreateRequest, type CreateResult } from './passkey'
import { newId, seal, unseal } from './crypto'
import { auditLogins, type PasswordIssue } from './audit'
import { readLoginsCsv, writeLoginsCsv } from './csv'
import { matchScore, parseOrigin, siteOf } from './match'
import { emptyVault, type LoginEntry, type LoginSummary, type PasskeyEntry, type PasskeySummary, type VaultData } from './types'

/** Where the encrypted blob lives. The browser uses a file per profile; a standalone app can use anything. */
export interface VaultStorage {
  read(): Buffer | null
  write(data: Buffer): void
}

const summary = ({ password: _p, ...rest }: LoginEntry): LoginSummary => rest
const passkeySummary = (p: PasskeyEntry): PasskeySummary => ({
  id: p.id,
  rpId: p.rpId,
  rpName: p.rpName,
  userName: p.userName,
  displayName: p.displayName,
  createdAt: p.createdAt,
  lastUsedAt: p.lastUsedAt
})

export interface LoginInput {
  url: string
  username: string
  password: string
  name?: string
  note?: string
}

/** Wrong key or corrupted file. The file is left untouched. */
export class VaultUnreadableError extends Error {
  constructor() {
    super('The password vault could not be opened')
  }
}

/**
 * An encrypted set of logins and passkeys. The whole document is one AES-256-GCM blob that is rewritten on every
 * change (small data, atomic with the storage adapter), so there is no partial-write state to repair.
 */
export class PasswordVault {
  private data: VaultData
  private key: Buffer | null

  constructor(
    private storage: VaultStorage,
    key: Buffer
  ) {
    this.key = Buffer.from(key)
    const blob = storage.read()
    if (!blob) {
      this.data = emptyVault()
      return
    }
    const plain = unseal(this.key, blob)
    if (!plain) throw new VaultUnreadableError()
    this.data = { ...emptyVault(), ...(JSON.parse(plain.toString('utf8')) as Partial<VaultData>) }
  }

  /** Forget the key. The instance is unusable afterwards. */
  lock(): void {
    this.key?.fill(0)
    this.key = null
  }

  private persist(): void {
    if (!this.key) throw new Error('Vault is locked')
    this.storage.write(seal(this.key, Buffer.from(JSON.stringify(this.data), 'utf8')))
  }

  private live(): VaultData {
    if (!this.key) throw new Error('Vault is locked')
    return this.data
  }

  // ── logins ──
  listLogins(): LoginSummary[] {
    return this.live().logins.map(summary)
  }

  getPassword(id: string): { username: string; password: string } | null {
    const l = this.live().logins.find((x) => x.id === id)
    return l ? { username: l.username, password: l.password } : null
  }

  addLogin(input: LoginInput): LoginSummary {
    const o = parseOrigin(input.url)
    if (!o) throw new Error('Invalid URL')
    const now = Date.now()
    const login: LoginEntry = {
      id: newId(),
      origin: o.origin,
      name: (input.name ?? '').trim().slice(0, 100) || o.host,
      username: input.username.slice(0, 500),
      password: input.password.slice(0, 2000),
      note: (input.note ?? '').slice(0, 5000),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null
    }
    this.live().logins.push(login)
    this.persist()
    return summary(login)
  }

  updateLogin(id: string, patch: Partial<Omit<LoginInput, 'url'>> & { url?: string }): void {
    const l = this.live().logins.find((x) => x.id === id)
    if (!l) return
    if (patch.url !== undefined) {
      const o = parseOrigin(patch.url)
      if (!o) throw new Error('Invalid URL')
      l.origin = o.origin
    }
    if (patch.name !== undefined) l.name = patch.name.trim().slice(0, 100) || parseOrigin(l.origin)?.host || l.name
    if (patch.username !== undefined) l.username = patch.username.slice(0, 500)
    if (patch.password !== undefined) l.password = patch.password.slice(0, 2000)
    if (patch.note !== undefined) l.note = patch.note.slice(0, 5000)
    l.updatedAt = Date.now()
    this.persist()
  }

  removeLogin(id: string): void {
    const d = this.live()
    d.logins = d.logins.filter((x) => x.id !== id)
    this.persist()
  }

  markUsed(id: string): void {
    const l = this.live().logins.find((x) => x.id === id)
    if (!l) return
    l.lastUsedAt = Date.now()
    this.persist()
  }

  /** Logins that fit a page, best match first. Exact-origin logins come before same-site ones. */
  loginsFor(pageUrl: string): LoginSummary[] {
    return this.live()
      .logins.map((l) => ({ l, s: matchScore(l.origin, pageUrl) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || (b.l.lastUsedAt ?? 0) - (a.l.lastUsedAt ?? 0))
      .map((x) => summary(x.l))
  }

  /**
   * What to do with a login a page just submitted: save it, update a changed password, or ignore.
   * Only exact-origin entries are considered "the same account", so a sibling subdomain never gets overwritten.
   */
  classifySubmission(pageUrl: string, username: string, password: string): { action: 'new' | 'update' | 'none' | 'never'; existingId?: string } {
    const site = siteOf(pageUrl)
    if (!site || !password) return { action: 'none' }
    const d = this.live()
    if (d.neverSave.includes(site)) return { action: 'never' }
    const same = d.logins.find((l) => matchScore(l.origin, pageUrl) === 3 && l.username === username)
    if (!same) return { action: 'new' }
    return same.password === password ? { action: 'none' } : { action: 'update', existingId: same.id }
  }

  /** Weak and reused passwords, by login id. Contains no password text. */
  audit(): Record<string, PasswordIssue[]> {
    return auditLogins(this.live().logins)
  }

  // ── never-save list ──
  neverSave(): string[] {
    return [...this.live().neverSave]
  }
  addNeverSave(pageUrl: string): void {
    const site = siteOf(pageUrl)
    if (!site) return
    const d = this.live()
    if (!d.neverSave.includes(site)) d.neverSave.push(site)
    this.persist()
  }
  removeNeverSave(site: string): void {
    const d = this.live()
    d.neverSave = d.neverSave.filter((s) => s !== site)
    this.persist()
  }

  // ── passkeys ──
  listPasskeys(): PasskeySummary[] {
    return this.live().passkeys.map(passkeySummary)
  }

  passkeysFor(rpId: string, allow?: string[]): PasskeySummary[] {
    return this.live()
      .passkeys.filter((p) => p.rpId === rpId && (!allow?.length || allow.includes(p.credentialId)))
      .sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt))
      .map(passkeySummary)
  }

  createPasskey(req: CreateRequest): CreateResult {
    const d = this.live()
    const result = createPasskey(req)
    // a site re-registering the same user replaces the old credential (spec: excludeCredentials is the site's job)
    d.passkeys = d.passkeys.filter((p) => !(p.rpId === req.rpId && p.userHandle === req.user.id))
    d.passkeys.push(result.entry)
    this.persist()
    return result
  }

  assertPasskey(id: string, req: AssertRequest): AssertResult | null {
    const p = this.live().passkeys.find((x) => x.id === id)
    if (!p) return null
    const result = signAssertion(p, req)
    p.lastUsedAt = Date.now()
    this.persist()
    return result
  }

  removePasskey(id: string): void {
    const d = this.live()
    d.passkeys = d.passkeys.filter((p) => p.id !== id)
    this.persist()
  }

  hasCredentialId(rpId: string, ids: string[]): boolean {
    return this.live().passkeys.some((p) => p.rpId === rpId && ids.includes(p.credentialId))
  }

  // ── import / export ──
  importCsv(text: string): { added: number; skipped: number } {
    let added = 0
    let skipped = 0
    const d = this.live()
    for (const r of readLoginsCsv(text)) {
      const o = parseOrigin(r.url.includes('://') ? r.url : `https://${r.url}`)
      if (!o) {
        skipped++
        continue
      }
      if (d.logins.some((l) => l.origin === o.origin && l.username === r.username && l.password === r.password)) {
        skipped++
        continue
      }
      const now = Date.now()
      d.logins.push({ id: newId(), origin: o.origin, name: r.name.trim().slice(0, 100) || o.host, username: r.username, password: r.password, note: r.note, createdAt: now, updatedAt: now, lastUsedAt: null })
      added++
    }
    if (added) this.persist()
    return { added, skipped }
  }

  /** Plain-text export of every login. The caller must have re-authenticated the user first. */
  exportCsv(): string {
    return writeLoginsCsv(this.live().logins.map((l) => ({ name: l.name, url: l.origin, username: l.username, password: l.password, note: l.note })))
  }
}

export { b64u }
