import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { HistoryEntry } from '@shared/types'
import { Icon } from '../components/Icons'
import { Tile } from '../components/Tile'
import { api, hostOf, useData } from '../hooks'

function dayLabel(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const y = new Date()
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

export function History(): ReactElement {
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    document.title = 'History'
    const t = setTimeout(() => setDebounced(q), 150)
    return () => clearTimeout(t)
  }, [q])

  const entries = useData<HistoryEntry[]>(['history'], () => api.invoke('history:list', debounced), [])
  // reload when the query changes
  const [rows, setRows] = useState<HistoryEntry[]>([])
  useEffect(() => {
    let alive = true
    void api.invoke('history:list', debounced).then((r) => alive && setRows(r))
    return () => {
      alive = false
    }
  }, [debounced, entries])

  const groups = useMemo(() => {
    const m = new Map<string, HistoryEntry[]>()
    for (const e of rows) {
      const k = dayLabel(e.visitedAt)
      m.set(k, [...(m.get(k) ?? []), e])
    }
    return [...m.entries()]
  }, [rows])

  return (
    <div className="page">
      <div className="page-wrap">
        <div className="page-head">
          <h1>History</h1>
          <input className="search-input" placeholder="Search history" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn danger" disabled={rows.length === 0} onClick={() => confirm('Clear all browsing history for this profile?') && void api.invoke('history:clear')}>
            <Icon name="trash" /> Clear all
          </button>
        </div>
        {rows.length === 0 ? (
          <div className="empty">{debounced ? `Nothing found for “${debounced}”.` : 'Your browsing history will show up here.'}</div>
        ) : (
          <div className="card">
            {groups.map(([label, items]) => (
              <div key={label}>
                <div className="group-title">{label}</div>
                {items.map((h) => (
                  <div className="list-item" key={h.id}>
                    <span className="sub" style={{ width: 62, flex: 'none' }}>
                      {new Date(h.visitedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <Tile url={h.url} title={h.title} size={28} />
                    <div className="main">
                      <div className="title">
                        <a href={h.url}>{h.title}</a>
                      </div>
                      <div className="sub">{hostOf(h.url)}</div>
                    </div>
                    <div className="actions">
                      <button className="icon-btn" title="Remove from history" onClick={() => void api.invoke('history:remove', h.id)}>
                        <Icon name="close" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
