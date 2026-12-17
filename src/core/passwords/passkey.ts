import crypto from 'crypto'
import { newId } from './crypto'
import type { PasskeyEntry } from './types'

/**
 * A software WebAuthn authenticator: ES256 (P-256) discoverable credentials, "none" attestation, single device
 * (no backup flags), signature counter fixed at 0 (allowed by the spec for authenticators without a counter).
 * It is pure: callers decide who may use it and where entries are stored.
 */

export const b64u = {
  enc: (b: Buffer | Uint8Array): string => Buffer.from(b).toString('base64url'),
  dec: (s: string): Buffer => Buffer.from(s, 'base64url')
}

// ── minimal CBOR (only what WebAuthn needs: ints, byte/text strings, arrays, maps) ──
type Cbor = number | string | Buffer | Cbor[] | Map<Cbor, Cbor>

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n])
  if (n < 256) return Buffer.from([(major << 5) | 24, n])
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255])
  const b = Buffer.alloc(5)
  b[0] = (major << 5) | 26
  b.writeUInt32BE(n, 1)
  return b
}

export function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') {
    const s = Buffer.from(v, 'utf8')
    return Buffer.concat([head(3, s.length), s])
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v])
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)])
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
}

const sha256 = (b: Buffer | string): Buffer => crypto.createHash('sha256').update(b).digest()

const FLAG_UP = 0x01
const FLAG_UV = 0x04
const FLAG_AT = 0x40

export interface CreateRequest {
  rpId: string
  rpName: string
  /** the page origin, as the browser (not the page) reports it */
  origin: string
  /** challenge bytes from the site, base64url */
  challenge: string
  user: { id: string; name: string; displayName: string }
}

export interface CreateResult {
  entry: PasskeyEntry
  credentialId: string
  clientDataJSON: string
  attestationObject: string
  authenticatorData: string
  /** SPKI DER, base64url (for AuthenticatorAttestationResponse.getPublicKey) */
  publicKeySpki: string
}

export function createPasskey(req: CreateRequest): CreateResult {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  const x = b64u.dec(jwk.x as string)
  const y = b64u.dec(jwk.y as string)
  // COSE_Key: kty EC2, alg ES256, crv P-256, x, y
  const cose = cbor(
    new Map<Cbor, Cbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, x],
      [-3, y]
    ])
  )
  const credId = crypto.randomBytes(32)
  const authData = Buffer.concat([
    sha256(req.rpId),
    Buffer.from([FLAG_UP | FLAG_UV | FLAG_AT]),
    Buffer.alloc(4), // signCount
    Buffer.alloc(16), // AAGUID: none
    Buffer.from([credId.length >> 8, credId.length & 255]),
    credId,
    cose
  ])
  const attestation = cbor(
    new Map<Cbor, Cbor>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData]
    ])
  )
  const clientData = JSON.stringify({ type: 'webauthn.create', challenge: req.challenge, origin: req.origin, crossOrigin: false })
  const now = Date.now()
  const entry: PasskeyEntry = {
    id: newId(),
    credentialId: b64u.enc(credId),
    rpId: req.rpId,
    rpName: req.rpName || req.rpId,
    userHandle: req.user.id,
    userName: req.user.name,
    displayName: req.user.displayName || req.user.name,
    privateKey: b64u.enc(privateKey.export({ format: 'der', type: 'pkcs8' })),
    publicKey: b64u.enc(cose),
    alg: -7,
    createdAt: now,
    lastUsedAt: null
  }
  return {
    entry,
    credentialId: entry.credentialId,
    clientDataJSON: b64u.enc(Buffer.from(clientData)),
    attestationObject: b64u.enc(attestation),
    authenticatorData: b64u.enc(authData),
    publicKeySpki: b64u.enc(publicKey.export({ format: 'der', type: 'spki' }))
  }
}

export interface AssertRequest {
  origin: string
  challenge: string
}

export interface AssertResult {
  credentialId: string
  clientDataJSON: string
  authenticatorData: string
  signature: string
  userHandle: string
}

export function signAssertion(entry: PasskeyEntry, req: AssertRequest): AssertResult {
  const authData = Buffer.concat([sha256(entry.rpId), Buffer.from([FLAG_UP | FLAG_UV]), Buffer.alloc(4)])
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: req.challenge, origin: req.origin, crossOrigin: false }))
  const key = crypto.createPrivateKey({ key: b64u.dec(entry.privateKey), format: 'der', type: 'pkcs8' })
  const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientData)]), { key, dsaEncoding: 'der' })
  return {
    credentialId: entry.credentialId,
    clientDataJSON: b64u.enc(clientData),
    authenticatorData: b64u.enc(authData),
    signature: b64u.enc(signature),
    userHandle: entry.userHandle
  }
}
