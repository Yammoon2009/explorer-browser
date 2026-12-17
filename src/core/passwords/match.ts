import { getDomain, getPublicSuffix } from 'tldts'

const OPTS = { allowPrivateDomains: true } as const

export interface ParsedOrigin {
  scheme: 'https:' | 'http:'
  host: string
  origin: string
  /** registrable domain (eTLD+1), or the host itself for localhost / IPs */
  site: string
  secure: boolean
}

const isLocal = (host: string): boolean => host === 'localhost' || host.endsWith('.localhost') || /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host === '[::1]'

export function parseOrigin(url: string): ParsedOrigin | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase()
  if (!host) return null
  const site = getDomain(host, OPTS) ?? host
  // http is only trusted on loopback addresses
  return { scheme: u.protocol, host, origin: u.origin, site, secure: u.protocol === 'https:' || isLocal(host) }
}

/**
 * How well a saved login's origin fits the page. 0 = never offer it.
 * - exact origin: 3
 * - same host on a secure page, other port/scheme upgrade: 2 only when the page is https
 * - same registrable domain (login.example.com <-> www.example.com): 1, only on https pages
 * Credentials saved on https are never offered on plain http (no downgrade).
 */
export function matchScore(savedOrigin: string, pageUrl: string): number {
  const saved = parseOrigin(savedOrigin)
  const page = parseOrigin(pageUrl)
  if (!saved || !page || !page.secure) return 0
  if (saved.scheme === 'https:' && page.scheme !== 'https:' && !isLocal(page.host)) return 0
  if (saved.origin === page.origin) return 3
  if (saved.host === page.host) return 2
  if (saved.site === page.site && saved.site.includes('.')) return 1
  return 0
}

/** WebAuthn: the RP ID must be the origin's host or a parent domain of it, and never a public suffix. */
export function validRpId(pageUrl: string, rpId: string): boolean {
  const page = parseOrigin(pageUrl)
  const id = rpId.toLowerCase()
  if (!page || !page.secure || !id) return false
  if (id === page.host) return true
  if (!page.host.endsWith('.' + id)) return false
  if (getPublicSuffix(id, OPTS) === id) return false
  return true
}

export const siteOf = (url: string): string | null => parseOrigin(url)?.site ?? null
