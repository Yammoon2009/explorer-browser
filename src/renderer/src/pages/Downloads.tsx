import { useEffect, useState, type ReactElement } from 'react'
import type { DownloadEntry } from '@shared/types'
import { Icon } from '../components/Icons'
import { api, formatBytes, hostOf, useData } from '../hooks'

export function Downloads(): ReactElement {
  const items = useData<DownloadEntry[]>(['downloads'], () => api.invoke('downloads:list'), [])
  const [q, setQ] = useState('')
  useEffect(() => {
    document.title = 'Downloads'
  }, [])

  const needle = q.trim().toLowerCase()
  const rows = needle ? items.filter((d) => d.filename.toLowerCase().includes(needle) || d.url.toLowerCase().includes(needle)) : items
  const [note, setNote] = useState<string | null>(null)
  const moveToVault = async (id: string): Promise<void> => {
    let msg: string
    try {
      const s = await api.invoke('vault:status')
      if (!s.exists) msg = 'Create your vault first (menu, then Vault).'
      else if (!s.unlocked) msg = 'Unlock your vault first (menu, then Vault).'
      else {
        const r = await api.invoke('vault:addDownload', id)
        msg = r.ok ? 'Moved to the vault and encrypted' : (r.error ?? 'Could not move the file')
      }
    } catch {
      msg = 'Could not move the file'
    }
    setNote(msg)
    setTimeout(() => setNote(null), 3500)
  }
  const act = (ch: 'downloads:pause' | 'downloads:resume' | 'downloads:cancel' | 'downloads:open' | 'downloads:show' | 'downloads:remove', id: string): void => void api.invoke(ch, id)

  return (
    <div className="page">
      <div className="page-wrap">
        <div className="page-head">
          <h1>Downloads</h1>
          <input className="search-input" placeholder="Search downloads" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn" disabled={items.every((d) => d.state === 'progressing' || d.state === 'paused')} onClick={() => void api.invoke('downloads:clear')}>
            Clear all
          </button>
        </div>
        {note && <div className="badge ok" style={{ marginBottom: 12 }}>{note}</div>}
        {rows.length === 0 ? (
          <div className="empty">{needle ? 'No matching downloads.' : 'No downloads yet.'}</div>
        ) : (
          <div className="card">
            {rows.map((d) => {
              const live = d.state === 'progressing' || d.state === 'paused'
              const pct = d.totalBytes > 0 ? Math.min(100, (d.receivedBytes / d.totalBytes) * 100) : 0
              return (
                <div className="list-item" key={d.id} style={{ alignItems: 'flex-start', padding: '12px 16px' }}>
                  <div className="tile" style={{ background: 'var(--surface-2)', color: 'var(--text-dim)' }}>
                    <Icon name="download" size={18} />
                  </div>
                  <div className="main">
                    <div className="title" style={d.state === 'cancelled' ? { textDecoration: 'line-through', color: 'var(--text-dim)' } : undefined}>
                      {d.filename}
                    </div>
                    <div className="sub">
                      {live
                        ? `${formatBytes(d.receivedBytes)}${d.totalBytes > 0 ? ` of ${formatBytes(d.totalBytes)}` : ''}${d.state === 'paused' ? ' · Paused' : ''}`
                        : d.state === 'completed'
                          ? `${formatBytes(d.totalBytes || d.receivedBytes)} · ${hostOf(d.url)}`
                          : d.state === 'cancelled'
                            ? 'Cancelled'
                            : 'Failed'}
                    </div>
                    {live && (
                      <div className="progress">
                        <div style={{ width: `${d.totalBytes > 0 ? pct : 100}%`, opacity: d.totalBytes > 0 ? 1 : 0.4 }} />
                      </div>
                    )}
                  </div>
                  <div className="actions" style={{ opacity: 1 }}>
                    {d.state === 'progressing' && (
                      <button className="icon-btn" title="Pause" onClick={() => act('downloads:pause', d.id)}>
                        <Icon name="pause" />
                      </button>
                    )}
                    {d.state === 'paused' && (
                      <button className="icon-btn" title="Resume" onClick={() => act('downloads:resume', d.id)}>
                        <Icon name="play" />
                      </button>
                    )}
                    {live && (
                      <button className="icon-btn" title="Cancel" onClick={() => act('downloads:cancel', d.id)}>
                        <Icon name="close" />
                      </button>
                    )}
                    {d.state === 'completed' && (
                      <button className="icon-btn" title="Open file" onClick={() => act('downloads:open', d.id)}>
                        <Icon name="external" />
                      </button>
                    )}
                    {d.state === 'completed' && (
                      <button className="icon-btn" title="Move to encrypted vault" onClick={() => void moveToVault(d.id)}>
                        <Icon name="lock" />
                      </button>
                    )}
                    {!live && (
                      <button className="icon-btn" title="Show in folder" onClick={() => act('downloads:show', d.id)}>
                        <Icon name="folder" />
                      </button>
                    )}
                    {!live && (
                      <button className="icon-btn" title="Remove from list" onClick={() => act('downloads:remove', d.id)}>
                        <Icon name="trash" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
