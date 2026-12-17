// Run: npx esbuild scripts/test-passwords.ts --bundle --platform=node --outfile=%TEMP%/t.cjs && node %TEMP%/t.cjs
import assert from 'assert'
import crypto from 'crypto'
import { PasswordVault, VaultUnreadableError, type VaultStorage } from '../src/core/passwords/vault'
import { generatePassword } from '../src/core/passwords/generator'
import { matchScore, validRpId } from '../src/core/passwords/match'
import { b64u } from '../src/core/passwords/passkey'
import { readLoginsCsv, writeLoginsCsv } from '../src/core/passwords/csv'

let n = 0
const t = (name: string, fn: () => void): void => {
  fn()
  n++
  console.log('ok  ', name)
}

const mem = (): VaultStorage & { blob: Buffer | null } => ({
  blob: null,
  read() {
    return this.blob
  },
  write(d) {
    this.blob = d
  }
})
const key = crypto.randomBytes(32)

t('vault round-trips and is encrypted at rest', () => {
  const s = mem()
  const v = new PasswordVault(s, key)
  v.addLogin({ url: 'https://example.com/login', username: 'alice', password: 'hunter2-SECRET' })
  assert.ok(s.blob && !s.blob.includes('hunter2-SECRET') && !s.blob.includes('alice'))
  const v2 = new PasswordVault(s, key)
  assert.equal(v2.listLogins().length, 1)
  assert.equal(v2.getPassword(v2.listLogins()[0].id)?.password, 'hunter2-SECRET')
  assert.ok(!('password' in v2.listLogins()[0]))
})

t('wrong key and tampering are refused, file untouched', () => {
  const s = mem()
  new PasswordVault(s, key).addLogin({ url: 'https://a.com', username: 'u', password: 'p' })
  const before = Buffer.from(s.blob!)
  assert.throws(() => new PasswordVault(s, crypto.randomBytes(32)), VaultUnreadableError)
  const bad = Buffer.from(before)
  bad[bad.length - 1] ^= 1
  s.blob = bad
  assert.throws(() => new PasswordVault(s, key), VaultUnreadableError)
})

t('lock() makes the instance unusable', () => {
  const v = new PasswordVault(mem(), key)
  v.lock()
  assert.throws(() => v.listLogins())
})

t('site matching: exact, same site, never downgrade, never cross-site', () => {
  assert.equal(matchScore('https://example.com', 'https://example.com/a'), 3)
  assert.equal(matchScore('https://example.com', 'https://example.com:8443/a'), 2) // same host, other port
  assert.equal(matchScore('https://login.example.com', 'https://www.example.com'), 1)
  assert.equal(matchScore('https://example.com', 'http://example.com'), 0)
  assert.equal(matchScore('https://example.com', 'https://evil-example.com'), 0)
  assert.equal(matchScore('https://example.com', 'https://example.com.evil.com'), 0)
  assert.equal(matchScore('https://alice.github.io', 'https://bob.github.io'), 0)
  assert.equal(matchScore('http://localhost:3000', 'http://localhost:3000'), 3)
  assert.equal(matchScore('https://example.com', 'file:///x'), 0)
})

t('classifySubmission: new / update / none / never', () => {
  const v = new PasswordVault(mem(), key)
  assert.equal(v.classifySubmission('https://a.com/login', 'u', 'p1').action, 'new')
  v.addLogin({ url: 'https://a.com/login', username: 'u', password: 'p1' })
  assert.equal(v.classifySubmission('https://a.com/x', 'u', 'p1').action, 'none')
  assert.equal(v.classifySubmission('https://a.com/x', 'u', 'p2').action, 'update')
  assert.equal(v.classifySubmission('https://a.com/x', 'other', 'p2').action, 'new')
  v.addNeverSave('https://sub.b.com')
  assert.equal(v.classifySubmission('https://www.b.com', 'u', 'p').action, 'never')
})

t('loginsFor orders exact before same-site', () => {
  const v = new PasswordVault(mem(), key)
  v.addLogin({ url: 'https://www.example.com', username: 'sibling', password: 'x' })
  v.addLogin({ url: 'https://accounts.example.com', username: 'exact', password: 'x' })
  assert.deepEqual(
    v.loginsFor('https://accounts.example.com/signin').map((l) => l.username),
    ['exact', 'sibling']
  )
})

t('rpId validation', () => {
  assert.ok(validRpId('https://login.example.com', 'example.com'))
  assert.ok(validRpId('https://login.example.com', 'login.example.com'))
  assert.ok(!validRpId('https://example.com', 'login.example.com'))
  assert.ok(!validRpId('https://example.com', 'com'))
  assert.ok(!validRpId('https://evil-example.com', 'example.com'))
  assert.ok(!validRpId('http://example.com', 'example.com'))
  assert.ok(validRpId('http://localhost:3000', 'localhost'))
  assert.ok(!validRpId('https://a.github.io', 'github.io'))
})

t('passkey: create, parse authenticator data, sign and verify', () => {
  const v = new PasswordVault(mem(), key)
  const challenge = b64u.enc(crypto.randomBytes(32))
  const made = v.createPasskey({ rpId: 'example.com', rpName: 'Example', origin: 'https://example.com', challenge, user: { id: b64u.enc(Buffer.from('user-1')), name: 'alice', displayName: 'Alice' } })
  const ad = b64u.dec(made.authenticatorData)
  assert.ok(ad.subarray(0, 32).equals(crypto.createHash('sha256').update('example.com').digest()))
  assert.equal(ad[32], 0x45) // UP | UV | AT
  assert.equal(ad.readUInt16BE(53), 32) // credential id length
  assert.ok(ad.subarray(55, 87).equals(b64u.dec(made.credentialId)))
  assert.deepEqual(JSON.parse(b64u.dec(made.clientDataJSON).toString()), { type: 'webauthn.create', challenge, origin: 'https://example.com', crossOrigin: false })
  // attestationObject is a 3-entry CBOR map with fmt "none"
  const att = b64u.dec(made.attestationObject)
  assert.equal(att[0], 0xa3)
  assert.ok(att.includes(Buffer.from('none')))

  const [pk] = v.passkeysFor('example.com')
  const challenge2 = b64u.enc(crypto.randomBytes(32))
  const r = v.assertPasskey(pk.id, { origin: 'https://example.com', challenge: challenge2 })!
  const signed = Buffer.concat([b64u.dec(r.authenticatorData), crypto.createHash('sha256').update(b64u.dec(r.clientDataJSON)).digest()])
  const spki = crypto.createPublicKey({ key: b64u.dec(made.publicKeySpki), format: 'der', type: 'spki' })
  assert.ok(crypto.verify('sha256', signed, { key: spki, dsaEncoding: 'der' }, b64u.dec(r.signature)))
  assert.equal(b64u.dec(r.authenticatorData)[32], 0x05) // UP | UV
  // tampered data must not verify
  signed[0] ^= 1
  assert.ok(!crypto.verify('sha256', signed, { key: spki, dsaEncoding: 'der' }, b64u.dec(r.signature)))
  // re-registering the same user replaces the credential
  v.createPasskey({ rpId: 'example.com', rpName: 'Example', origin: 'https://example.com', challenge, user: { id: b64u.enc(Buffer.from('user-1')), name: 'alice', displayName: 'Alice' } })
  assert.equal(v.listPasskeys().length, 1)
  assert.ok(!('privateKey' in v.listPasskeys()[0]))
})

t('csv import/export round-trip incl. quotes, commas, newlines', () => {
  const rows = [{ name: 'A, "quoted"', url: 'https://a.com', username: 'u@a.com', password: 'p"w,d\nline', note: '=cmd' }]
  const text = writeLoginsCsv(rows)
  assert.deepEqual(readLoginsCsv(text), rows)
  const v = new PasswordVault(mem(), key)
  assert.deepEqual(v.importCsv('name,url,username,password\nx,example.org,bob,pw1\nx,example.org,bob,pw1\n'), { added: 1, skipped: 1 })
  assert.equal(v.listLogins()[0].origin, 'https://example.org')
  assert.ok(v.exportCsv().includes('pw1'))
})

t('generator honours options and is not constant', () => {
  const p = generatePassword({ length: 24, symbols: false })
  assert.equal(p.length, 24)
  assert.ok(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && !/[^A-Za-z0-9]/.test(p))
  assert.notEqual(generatePassword(), generatePassword())
  assert.ok(!/[0Oo1lI]/.test(generatePassword({ readable: true, length: 128 })))
})

t('audit flags weak and reused, never leaks passwords', () => {
  const v = new PasswordVault(mem(), key)
  const a = v.addLogin({ url: 'https://a.com', username: 'u', password: 'password123' })
  const b = v.addLogin({ url: 'https://b.com', username: 'u', password: 'Xk9#mQ2$vLp8@wZr' })
  const c = v.addLogin({ url: 'https://c.com', username: 'u', password: 'Xk9#mQ2$vLp8@wZr' })
  const d = v.addLogin({ url: 'https://d.com', username: 'u', password: 'aaaaaaaaaaaa' })
  const e = v.addLogin({ url: 'https://e.com', username: 'u', password: 'T7!pqzRwn4Kd' })
  const f = v.addLogin({ url: 'https://f.com', username: 'u', password: 'abc123' })
  const r = v.audit()
  assert.deepEqual(r[a.id], ['weak'])
  assert.deepEqual(r[b.id], ['reused'])
  assert.deepEqual(r[c.id], ['reused'])
  assert.deepEqual(r[d.id], ['weak'])
  assert.equal(r[e.id], undefined)
  assert.deepEqual(r[f.id], ['weak'])
  assert.ok(!JSON.stringify(r).includes('Xk9'))
})

console.log(`\n${n} tests passed`)
