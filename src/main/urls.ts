import { pathToFileURL } from 'url'
import path from 'path'
import { SEARCH_ENGINES } from '../shared/types'

export const INTERNAL_PAGES = ['newtab', 'settings', 'bookmarks', 'history', 'downloads', 'vault', 'error'] as const
export type InternalPage = (typeof INTERNAL_PAGES)[number]

/** URL of the bundled React UI (dev server or packaged index.html). Query selects the page. */
export const internalBase: string = process.env['ELECTRON_RENDERER_URL']
  ? process.env['ELECTRON_RENDERER_URL']
  : pathToFileURL(path.join(__dirname, '../renderer/index.html')).href

export function internalUrl(page: string, params: Record<string, string> = {}): string {
  const u = new URL(internalBase)
  u.searchParams.set('page', page)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return u.toString()
}

export function isInternalUrl(url: string): boolean {
  try {
    const a = new URL(url)
    const b = new URL(internalBase)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}

export function internalPageOf(url: string): string | null {
  if (!isInternalUrl(url)) return null
  return new URL(url).searchParams.get('page')
}

/** Address-bar representation of a real URL. */
export function toDisplayUrl(url: string): string {
  if (!url) return ''
  if (isInternalUrl(url)) {
    const u = new URL(url)
    const page = u.searchParams.get('page') ?? 'newtab'
    if (page === 'error') return u.searchParams.get('url') ?? ''
    if (page === 'lock') return ''
    return `browser://${page}`
  }
  return url
}

const SCHEME = /^([a-z][a-z0-9+.-]*):/i
const SAFE_SCHEMES = new Set(['http', 'https', 'file', 'about', 'view-source', 'blob'])

/** Turns whatever the user typed into a loadable URL ('' if it cannot/should not be loaded). */
export function resolveInput(input: string, searchEngineId: string): string {
  const s = input.trim()
  if (!s) return ''

  const browser = /^browser:\/\/([a-z]+)\/?(#[\w-]*)?$/i.exec(s)
  if (browser) {
    const page = browser[1].toLowerCase()
    return (INTERNAL_PAGES as readonly string[]).includes(page) && page !== 'error' ? internalUrl(page) + (browser[2] ?? '') : ''
  }
  if (/^browser:/i.test(s)) return ''

  const scheme = SCHEME.exec(s)
  const looksLikeHostPort = /^(localhost|\[[0-9a-f:]+\]|(\d{1,3}\.){3}\d{1,3}|[^\s/:]+\.[^\s/:.]+):\d+/i.test(s)
  if (scheme && !looksLikeHostPort) {
    return SAFE_SCHEMES.has(scheme[1].toLowerCase()) ? s : search(s, searchEngineId)
  }

  if (!/\s/.test(s)) {
    if (/^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(:\d+)?([/?#].*)?$/i.test(s)) return 'http://' + s
    if (/^[^\s/?#:]+\.[^\s/?#:.]+(:\d+)?([/?#].*)?$/.test(s)) return 'https://' + s
  }
  return search(s, searchEngineId)
}

export function search(query: string, engineId: string): string {
  const engine = SEARCH_ENGINES.find((e) => e.id === engineId) ?? SEARCH_ENGINES[0]
  return engine.url.replace('%s', encodeURIComponent(query))
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}
