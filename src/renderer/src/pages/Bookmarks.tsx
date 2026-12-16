import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { Bookmark } from '@shared/types'
import { Icon } from '../components/Icons'
import { Modal } from '../components/Modal'
import { Tile } from '../components/Tile'
import { api, hostOf, useData } from '../hooks'

type Editing = { id?: string; type: 'bookmark' | 'folder'; title: string; url: string; parentId: string | null } | null

export function Bookmarks(): ReactElement {
  const bookmarks = useData<Bookmark[]>(['bookmarks'], () => api.invoke('bookmarks:list'), [])
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Editing>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    document.title = 'Bookmarks'
  }, [])

  const folders = useMemo(() => bookmarks.filter((b) => b.type === 'folder'), [bookmarks])
  const needle = q.trim().toLowerCase()
  const match = (b: Bookmark): boolean => !needle || b.title.toLowerCase().includes(needle) || (b.url ?? '').toLowerCase().includes(needle)

  const rootItems = bookmarks.filter((b) => b.parentId === null && b.type === 'bookmark' && match(b))
  const sections = [
    ...folders.map((f) => ({ folder: f, items: bookmarks.filter((b) => b.parentId === f.id && match(b)) })),
    { folder: null as Bookmark | null, items: rootItems }
  ].filter((s) => (s.folder ? !needle || s.items.length > 0 : s.items.length > 0))

  const save = async (): Promise<void> => {
    if (!editing) return
    const title = editing.title.trim()
    let url = editing.url.trim()
    if (editing.type === 'bookmark') {
      if (!url) return setError('Enter an address')
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url
      try {
        new URL(url)
      } catch {
        return setError('That address is not valid')
      }
    }
    if (!title && editing.type === 'folder') return setError('Enter a name')
    if (editing.id) {
      await api.invoke('bookmarks:update', editing.id, { title: title || url, ...(editing.type === 'bookmark' ? { url } : {}), parentId: editing.parentId })
    } else {
      await api.invoke('bookmarks:add', { title: title || url, url, type: editing.type, parentId: editing.parentId })
    }
    setEditing(null)
    setError(null)
  }

  const row = (b: Bookmark): ReactElement => (
    <div className="list-item" key={b.id}>
      <Tile url={b.url} title={b.title} size={32} />
      <div className="main">
        <div className="title">
          <a href={b.url}>{b.title}</a>
        </div>
        <div className="sub">{hostOf(b.url ?? '')} · {b.url}</div>
      </div>
      <div className="actions">
        <button className="icon-btn" title="Edit" onClick={() => setEditing({ id: b.id, type: 'bookmark', title: b.title, url: b.url ?? '', parentId: b.parentId })}>
          <Icon name="edit" />
        </button>
        <button className="icon-btn" title="Delete" onClick={() => void api.invoke('bookmarks:remove', b.id)}>
          <Icon name="trash" />
        </button>
      </div>
    </div>
  )

  return (
    <div className="page">
      <div className="page-wrap">
        <div className="page-head">
          <h1>Bookmarks</h1>
          <input className="search-input" placeholder="Search bookmarks" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn" onClick={() => setEditing({ type: 'folder', title: '', url: '', parentId: null })}>
            <Icon name="folder" /> New folder
          </button>
          <button className="btn primary" onClick={() => setEditing({ type: 'bookmark', title: '', url: '', parentId: null })}>
            <Icon name="plus" /> Add bookmark
          </button>
        </div>

        {bookmarks.length === 0 ? (
          <div className="empty">No bookmarks yet. Press Ctrl+D on any page to save it here.</div>
        ) : sections.length === 0 ? (
          <div className="empty">No bookmarks match “{q}”.</div>
        ) : (
          <div className="card">
            {sections.map((s) => (
              <div key={s.folder?.id ?? 'root'}>
                {s.folder && (
                  <div className="group-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Icon name="folder" size={14} />
                    <span style={{ flex: 1 }}>{s.folder.title}</span>
                    <button className="icon-btn sm" title="Rename folder" onClick={() => setEditing({ id: s.folder!.id, type: 'folder', title: s.folder!.title, url: '', parentId: null })}>
                      <Icon name="edit" size={14} />
                    </button>
                    <button
                      className="icon-btn sm"
                      title="Delete folder and its bookmarks"
                      onClick={() => confirm(`Delete folder “${s.folder!.title}” and everything in it?`) && void api.invoke('bookmarks:remove', s.folder!.id)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                )}
                {s.items.map(row)}
                {s.folder && s.items.length === 0 && <div className="list-item sub">Empty folder</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      {editing && (
        <Modal
          title={editing.id ? (editing.type === 'folder' ? 'Rename folder' : 'Edit bookmark') : editing.type === 'folder' ? 'New folder' : 'Add bookmark'}
          onClose={() => {
            setEditing(null)
            setError(null)
          }}
          onSubmit={() => void save()}
          error={error}
        >
          <input className="field" placeholder={editing.type === 'folder' ? 'Folder name' : 'Title'} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
          {editing.type === 'bookmark' && (
            <>
              <input className="field" placeholder="https://example.com" value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} />
              <select className="field" value={editing.parentId ?? ''} onChange={(e) => setEditing({ ...editing, parentId: e.target.value || null })}>
                <option value="">Bookmarks bar</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}
