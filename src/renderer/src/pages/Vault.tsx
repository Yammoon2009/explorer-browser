import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PinStatus, VaultItem, VaultStatus } from '@shared/types'
import { Icon } from '../components/Icons'
import { Modal } from '../components/Modal'
import { RecoveryCodeView } from '../components/Recovery'
import { api, formatBytes } from '../hooks'

type Dialog = null | 'create' | 'add' | 'destroy'

const pinInput = (value: string, set: (v: string) => void, placeholder: string, autoFocus = false): ReactElement => (
  <input
    className="field"
    type="password"
    inputMode="numeric"
    maxLength={8}
    placeholder={placeholder}
    value={value}
    autoFocus={autoFocus}
    onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
  />
)

export function Vault(): ReactElement {
  const [status, setStatus] = useState<VaultStatus | null>(null)
  const [pin, setPin] = useState<PinStatus | null>(null)
  const [items, setItems] = useState<VaultItem[]>([])
  const [dialog, setDialog] = useState<Dialog>(null)
  const [value, setValue] = useState('')
  const [deleteOriginals, setDeleteOriginals] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.title = 'Vault'
  }, [])

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([api.invoke('vault:status'), api.invoke('pin:status')])
    setStatus(s)
    setPin(p)
    if (s.unlocked) {
      try {
        setItems(await api.invoke('vault:list'))
      } catch {
        setItems([])
        setStatus(await api.invoke('vault:status'))
      }
    } else setItems([])
  }, [])

  useEffect(() => {
    void load()
    const off = api.on('data-changed', (k) => k === 'vault' && void load())
    // the vault re-locks itself after a few idle minutes; pick that up
    const t = setInterval(() => void load(), 20000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [load])

  const flash = (m: string): void => {
    setNote(m)
    setTimeout(() => setNote(null), 3500)
  }
  const close = (): void => {
    setDialog(null)
    setValue('')
    setError(null)
    setBusy(false)
  }
  const guard = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      flash(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : 'Something went wrong')
      void load()
    }
  }

  const unlock = async (): Promise<void> => {
    setBusy(true)
    const r = await api.invoke('vault:unlock', value)
    setBusy(false)
    if (!r.ok) return setError(r.locked ? `Too many attempts. Try again in ${r.locked}s` : (r.error ?? 'Incorrect PIN'))
    setValue('')
    setError(null)
    void load()
  }

  const submit = async (): Promise<void> => {
    if (dialog === 'create') {
      setBusy(true)
      const r = await api.invoke('vault:create', value)
      setBusy(false)
      if (!r.ok) return setError(r.error ?? 'Incorrect PIN')
      close()
      setCode(r.recoveryCode ?? null)
      void load()
    } else if (dialog === 'destroy') {
      setBusy(true)
      const r = await api.invoke('vault:destroy', value)
      setBusy(false)
      if (!r.ok) return setError(r.error ?? 'Incorrect PIN')
      close()
      void load()
    } else if (dialog === 'add') {
      const del = deleteOriginals
      close()
      await guard(async () => {
        const r = await api.invoke('vault:addFiles', del)
        if (r.added) flash(`${r.added} file${r.added === 1 ? '' : 's'} encrypted and added`)
        if (r.failed.length) flash(`${r.failed.length} file${r.failed.length === 1 ? '' : 's'} could not be added`)
        void load()
      })
    }
  }

  if (!status || !pin) return <div className="page" />

  return (
    <div className="page">
      <div className="page-wrap">
        <div className="page-head">
          <h1>Vault</h1>
          {status.exists && status.unlocked && (
            <>
              <button className="btn primary" onClick={() => setDialog('add')}>
                Add files
              </button>
              <button className="btn" onClick={() => void api.invoke('vault:lock')}>
                Lock now
              </button>
            </>
          )}
        </div>

        {note && <div className="badge ok" style={{ marginBottom: 12 }}>{note}</div>}

        {!status.exists && (
          <div className="card" style={{ padding: 20 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
              <div className="tile" style={{ background: 'var(--surface-2)', color: 'var(--text-dim)' }}>
                <Icon name="lock" size={18} />
              </div>
              <div style={{ flex: 1 }}>
                <div className="title" style={{ fontSize: 15, marginBottom: 6 }}>
                  An encrypted place for downloads
                </div>
                <p style={{ color: 'var(--text-dim)', lineHeight: 1.5, margin: '0 0 12px' }}>
                  Files you put in the vault are encrypted with AES-256 and can only be opened after you enter your PIN. Move a finished download into it from the Downloads page, or add files from your computer.
                </p>
                {pin.enabled ? (
                  <button className="btn primary" onClick={() => setDialog('create')}>
                    Create vault
                  </button>
                ) : (
                  <>
                    <p style={{ color: 'var(--text-dim)', margin: '0 0 10px' }}>The vault is protected by your PIN, so turn on the PIN lock first.</p>
                    <button className="btn primary" onClick={() => void api.invoke('tabs:new', 'browser://settings#security')}>
                      Open settings
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {status.exists && !status.unlocked && (
          <form
            className="card"
            style={{ padding: 20, maxWidth: 380 }}
            onSubmit={(e) => {
              e.preventDefault()
              void unlock()
            }}
          >
            <div className="title" style={{ fontSize: 15, marginBottom: 6 }}>
              Vault is locked
            </div>
            <p style={{ color: 'var(--text-dim)', margin: '0 0 12px' }}>Enter your PIN to open it. It locks itself again after 5 idle minutes.</p>
            {pinInput(value, setValue, 'PIN', true)}
            <div className="err-text">{error}</div>
            <button type="submit" className="btn primary" disabled={busy || value.length < 4}>
              Unlock
            </button>
          </form>
        )}

        {status.exists && status.unlocked && (
          <>
            {items.length === 0 ? (
              <div className="empty">The vault is empty. Use “Add files”, or move a download here from the Downloads page.</div>
            ) : (
              <div className="card">
                {items.map((it) => (
                  <div className="list-item" key={it.id} style={{ padding: '10px 16px' }}>
                    <div className="tile" style={{ background: 'var(--surface-2)', color: 'var(--text-dim)' }}>
                      <Icon name="lock" size={16} />
                    </div>
                    <div className="main">
                      <div className="title">{it.name}</div>
                      <div className="sub">
                        {formatBytes(it.size)} · added {new Date(it.addedAt).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="actions" style={{ opacity: 1 }}>
                      <button className="icon-btn" title="Open" onClick={() => void guard(() => api.invoke('vault:open', it.id))}>
                        <Icon name="external" />
                      </button>
                      <button
                        className="icon-btn"
                        title="Export a decrypted copy"
                        onClick={() =>
                          void guard(async () => {
                            if (await api.invoke('vault:export', it.id)) flash('Decrypted copy saved')
                          })
                        }
                      >
                        <Icon name="download" />
                      </button>
                      <button className="icon-btn" title="Delete from vault" onClick={() => void guard(() => api.invoke('vault:remove', it.id))}>
                        <Icon name="trash" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p style={{ color: 'var(--text-dim)', lineHeight: 1.5, marginTop: 16, fontSize: 12.5 }}>
              {items.length} file{items.length === 1 ? '' : 's'} · {formatBytes(status.bytes)}. “Open” decrypts a temporary copy so another app can read it; that copy is wiped when Explorer closes. Your PIN or recovery code is the only way in, so if you lose both, the files cannot be recovered.{' '}
              <a href="#" onClick={(e) => (e.preventDefault(), setDialog('destroy'))}>
                Delete the vault
              </a>
            </p>
          </>
        )}
      </div>

      {dialog && (
        <Modal
          title={dialog === 'create' ? 'Create vault' : dialog === 'destroy' ? 'Delete the vault' : 'Add files to the vault'}
          onClose={close}
          onSubmit={() => void submit()}
          submitLabel={dialog === 'create' ? 'Create' : dialog === 'destroy' ? 'Delete everything' : 'Choose files…'}
          danger={dialog === 'destroy'}
          error={error}
          busy={busy}
        >
          {dialog === 'create' && (
            <>
              <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 10px' }}>
                The vault key is protected by your PIN and your recovery code. Creating it issues a <b>new recovery code</b> (the old one stops working), which you’ll see next.
              </p>
              {pinInput(value, setValue, 'Your PIN', true)}
            </>
          )}
          {dialog === 'destroy' && (
            <>
              <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 10px' }}>
                This permanently deletes all {items.length} encrypted file{items.length === 1 ? '' : 's'}. It can’t be undone.
              </p>
              {pinInput(value, setValue, 'Your PIN', true)}
            </>
          )}
          {dialog === 'add' && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0 8px' }}>
              <input type="checkbox" checked={deleteOriginals} onChange={(e) => setDeleteOriginals(e.target.checked)} />
              Delete the original files after encrypting them
            </label>
          )}
        </Modal>
      )}

      {code && (
        <div className="modal-bg">
          <div className="modal">
            <h2>Save your new recovery code</h2>
            <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 8px', fontSize: 12.5 }}>
              It also unlocks your vault. Without your PIN or this code, vault files can’t be recovered.
            </p>
            <RecoveryCodeView code={code} onDone={() => setCode(null)} doneLabel="Done" />
          </div>
        </div>
      )}
    </div>
  )
}
