import crypto from 'crypto'

export interface GeneratorOptions {
  length?: number
  upper?: boolean
  lower?: boolean
  digits?: boolean
  symbols?: boolean
  /** drop look-alike characters (0 O o 1 l I) */
  readable?: boolean
}

const SETS = {
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?'
}
const LOOKALIKE = /[0Oo1lI]/g

/** Random password with at least one character from every enabled set. Uses rejection-free crypto.randomInt. */
export function generatePassword(opts: GeneratorOptions = {}): string {
  const length = Math.min(128, Math.max(8, Math.floor(opts.length ?? 20)))
  const enabled = (['upper', 'lower', 'digits', 'symbols'] as const).filter((k) => opts[k] ?? true)
  if (!enabled.length) enabled.push('lower')
  const sets = enabled.map((k) => (opts.readable ? SETS[k].replace(LOOKALIKE, '') : SETS[k]))
  const all = sets.join('')
  const out: string[] = sets.map((s) => s[crypto.randomInt(s.length)])
  while (out.length < length) out.push(all[crypto.randomInt(all.length)])
  // Fisher-Yates so the guaranteed characters are not always first
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out.join('')
}
