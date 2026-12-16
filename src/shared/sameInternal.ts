/**
 * True when `candidate` is the bundled UI page described by `base`. For file: URLs the path is compared
 * case-insensitively, because Windows paths are and Chromium may report the drive letter in a different case
 * than the app computed (D:/ vs d:/), which would otherwise make the app reject its own pages.
 */
export function isSameInternalPage(candidate: string, base: string): boolean {
  try {
    const a = new URL(candidate)
    const b = new URL(base)
    if (a.protocol !== b.protocol) return false
    if (a.protocol === 'file:') return a.pathname.toLowerCase() === b.pathname.toLowerCase()
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}
