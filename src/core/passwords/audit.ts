import type { LoginEntry } from './types'

export type PasswordIssue = 'weak' | 'reused'

// The very common passwords people still use. Not exhaustive: the length/variety checks catch the rest.
const COMMON = new Set([
  'password', 'password1', 'password123', '123456', '1234567', '12345678', '123456789', '1234567890', '12345', '1234', 'qwerty', 'qwerty123', 'qwertyuiop', 'abc123', 'letmein', 'welcome',
  'admin', 'admin123', 'iloveyou', 'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess', 'login', 'master', 'hello', 'freedom', 'whatever', 'trustno1', 'passw0rd', '000000', '111111',
  '123123', '654321', 'zaq12wsx', '1q2w3e4r', 'changeme', 'secret'
])

function charsetSize(p: string): number {
  let n = 0
  if (/[a-z]/.test(p)) n += 26
  if (/[A-Z]/.test(p)) n += 26
  if (/\d/.test(p)) n += 10
  if (/[^A-Za-z0-9]/.test(p)) n += 32
  return n
}

/** A rough strength estimate in bits: it only has to separate "obviously weak" from "fine", not rank good passwords. */
export function estimateBits(p: string): number {
  if (!p) return 0
  // repeated characters and runs (aaaa, 1234, abcd) add almost nothing
  let effective = 0
  for (let i = 0; i < p.length; i++) {
    const prev = p.charCodeAt(i - 1)
    const cur = p.charCodeAt(i)
    const step = i === 0 ? 99 : cur - prev
    if (step === 0 || step === 1 || step === -1) continue
    effective++
  }
  return Math.log2(Math.max(2, charsetSize(p))) * effective
}

export function isWeak(p: string): boolean {
  if (p.length < 8) return true
  if (COMMON.has(p.toLowerCase())) return true
  // "password" + digits, "qwerty" + symbol and similar
  if (COMMON.has(p.toLowerCase().replace(/[\d!@#$%^&*?._-]+$/, ''))) return true
  return estimateBits(p) < 40
}

/** Flags weak and reused passwords. Returns issues per login id and never any password text. */
export function auditLogins(logins: Pick<LoginEntry, 'id' | 'password'>[]): Record<string, PasswordIssue[]> {
  const seen = new Map<string, number>()
  for (const l of logins) seen.set(l.password, (seen.get(l.password) ?? 0) + 1)
  const out: Record<string, PasswordIssue[]> = {}
  for (const l of logins) {
    const issues: PasswordIssue[] = []
    if (isWeak(l.password)) issues.push('weak')
    if ((seen.get(l.password) ?? 0) > 1) issues.push('reused')
    if (issues.length) out[l.id] = issues
  }
  return out
}
