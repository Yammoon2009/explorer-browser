/**
 * Password manager core. Nothing under src/core imports Electron: it only needs Node's crypto and a storage
 * adapter, so the same code can back a standalone app later. The browser-specific parts (profiles, PIN prompts,
 * page autofill) live in src/main and src/preload and only call into this module.
 */

export const VAULT_VERSION = 1

export interface LoginEntry {
  id: string
  /** origin the login was saved on, e.g. https://accounts.example.com */
  origin: string
  /** display name, defaults to the host */
  name: string
  username: string
  password: string
  note: string
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export interface PasskeyEntry {
  id: string
  /** WebAuthn credential id, base64url */
  credentialId: string
  rpId: string
  rpName: string
  /** user.id from the site, base64url */
  userHandle: string
  userName: string
  displayName: string
  /** PKCS#8 DER, base64url. Only ever inside the encrypted vault. */
  privateKey: string
  /** COSE_Key (ES256), base64url */
  publicKey: string
  alg: -7
  createdAt: number
  lastUsedAt: number | null
}

export interface VaultData {
  v: typeof VAULT_VERSION
  logins: LoginEntry[]
  passkeys: PasskeyEntry[]
  /** registrable domains the user chose never to be asked about */
  neverSave: string[]
}

/** What the UI may see about a login. The password never leaves the vault without an explicit request. */
export type LoginSummary = Omit<LoginEntry, 'password'>

/** What the UI may see about a passkey: never the key material. */
export type PasskeySummary = Pick<PasskeyEntry, 'id' | 'rpId' | 'rpName' | 'userName' | 'displayName' | 'createdAt' | 'lastUsedAt'>

export const emptyVault = (): VaultData => ({ v: VAULT_VERSION, logins: [], passkeys: [], neverSave: [] })
