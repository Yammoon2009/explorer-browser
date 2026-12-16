import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { AdblockStatus, Bookmark, HistoryEntry } from '@shared/types'
import { Tile } from '../components/Tile'
import { api, hostOf, useData } from '../hooks'

export function NewTab(): ReactElement {
  const [q, setQ] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  const bookmarks = useData<Bookmark[]>(['bookmarks'], () => api.invoke('bookmarks:list'), [])
  const history = useData<HistoryEntry[]>(['history'], () => api.invoke('history:list'), [])
  const status = useData<AdblockStatus | null>(['adblock'], () => api.invoke('adblock:status'), null)

  useEffect(() => {
    document.title = 'New Tab'
  }, [])

  const tiles = useMemo(() => {
    const out: { url: string; title: string }[] = []
    const seen = new Set<string>()
    for (const b of bookmarks) {
      if (b.type === 'bookmark' && b.url && !seen.has(hostOf(b.url))) {
        seen.add(hostOf(b.url))
        out.push({ url: b.url, title: b.title })
      }
    }
    const freq = new Map<string, { url: string; title: string; n: number }>()
    for (const h of history) {
      const host = hostOf(h.url)
      const e = freq.get(host)
      if (e) e.n++
      else freq.set(host, { url: h.url, title: h.title, n: 1 })
    }
    for (const e of [...freq.values()].sort((a, b) => b.n - a.n)) {
      if (!seen.has(hostOf(e.url))) {
        seen.add(hostOf(e.url))
        out.push(e)
      }
    }
    return out.slice(0, 12)
  }, [bookmarks, history])

  return (
    <div className="ntp">
      <h1>Explorer</h1>
      <input
        ref={ref}
        className="ntp-search"
        autoFocus
        placeholder="Search the web or type a URL"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && q.trim()) void api.invoke('nav:go', q, false)
        }}
      />
      <div className="dial">
        {tiles.map((t) => (
          <a key={t.url} href={t.url} title={t.title}>
            <Tile url={t.url} title={t.title} />
            <span>{t.title || hostOf(t.url)}</span>
          </a>
        ))}
      </div>
      <div className="ntp-foot">
        {status?.enabled
          ? `${(status.totalBlocked ?? 0).toLocaleString()} ads and trackers blocked${status.loading ? ' · updating filters…' : ''}`
          : 'Ad blocking is off'}
      </div>
    </div>
  )
}
