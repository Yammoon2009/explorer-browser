import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import type { LoginSummary, PasskeySummary, PasswordsList, PasswordsStatus, PinStatus } from '@shared/types'
import { Icon, type IconName } from '../components/Icons'
import { Modal } from '../components/Modal'
import { api, hostOf, tileColor } from '../hooks'

interface Draft {
  id?: string
  url: string
  username: string
  password: string
  name: string
  note: string
}
const EMPTY: Draft = { url: '', username: '', password: '', name: '', note: '' }

type View = 'logins' | 'passkeys' | 'issues'
type Issues = Record<string, ('weak' | 'reused')[]>

const clean = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : 'Something went wrong')
const when = (t: number | null): string => (t ? new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'Never')

function Avatar({ seed, label, size = 40, icon }: { seed: string; label: string; size?: number; icon?: IconName }): ReactElement {
  return (
    <div className="pp-avatar" style={{ width: size, height: size, fontSize: size * 0.42, background: tileColor(seed) }}>
      {icon ? <Icon name={icon} size={size * 0.5} /> : (label.trim()[0] ?? '?').toUpperCase()}
    </div>
  )
}

function Field({ label, children, actions }: { label: string; children: ReactNode; actions?: ReactNode }): ReactElement {
  return (
    <div className="pp-field">
      <div className="pp-field-main">
        <div className="pp-field-label">{label}</div>
        <div className="pp-field-value">{children}</div>
      </div>
      <div className="pp-field-actions">{actions}</div>
    </div>
  )
}

function IconBtn({ icon, title, onClick }: { icon: IconName; title: string; onClick: () => void }): ReactElement {
  return (
    <button className="pp-icon" title={title} aria-label={title} onClick={onClick}>
      <Icon name={icon} size={17} />
    </button>
  )
}

export function Passwords(): ReactElement {
  const [status, setStatus] = useState<PasswordsStatus | null>(null)
  const [pin, setPin] = useState<PinStatus | null>(null)
  const [data, setData] = useState<PasswordsList>({ logins: [], passkeys: [], neverSave: [] })
  const [audit, setAudit] = useState<Issues>({})
  const [view, setView] = useState<View>('logins')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [draftErr, setDraftErr] = useState<string | null>(null)
  const [showDraftPw, setShowDraftPw] = useState(false)
  const [confirmDel, setConfirmDel] = useState<{ kind: 'login' | 'passkey'; id: string; name: string } | null>(null)
  // an action that needs the PIN, waiting for it to be entered
  const [needPin, setNeedPin] = useState<null | (() => Promise<void>)>(null)
  const [pinValue, setPinValue] = useState('')
  const [pinErr, setPinErr] = useState<string | null>(null)

  useEffect(() => {
    document.title = 'Passwords'
  }, [])

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([api.invoke('pm:status'), api.invoke('pin:status')])
    setStatus(s)
    setPin(p)
    if (s.available && !s.incognito) {
      setData(await api.invoke('pm:list'))
      setAudit(await api.invoke('pm:audit'))
    }
    if (!s.unlocked) setRevealed(null)
  }, [])

  useEffect(() => {
    void load()
    const off = api.on('data-changed', (k) => k === 'passwords' && void load())
    const t = setInterval(() => void load(), 20000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [load])

  const flash = (m: string): void => {
    setNote(m)
    setTimeout(() => setNote(null), 3000)
  }

  /** Runs `fn`; if it fails because the PIN window has expired, asks for the PIN and runs it again. */
  const run = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      const m = clean(e)
      if (/PIN/.test(m)) {
        setPinValue('')
        setPinErr(null)
        setNeedPin(() => fn)
      } else flash(m)
    }
  }

  const submitPin = async (): Promise<void> => {
    const r = await api.invoke('pm:unlock', pinValue)
    if (!r.ok) return setPinErr(r.error ?? 'Incorrect PIN')
    const again = needPin
    setNeedPin(null)
    setPinValue('')
    void load()
    if (again) await run(again)
  }

  const issueCount = Object.keys(audit).length
  const weak = Object.values(audit).filter((i) => i.includes('weak')).length
  const reused = Object.values(audit).filter((i) => i.includes('reused')).length

  const logins = useMemo(() => {
    const q = query.trim().toLowerCase()
    return [...data.logins]
      .filter((l) => view !== 'issues' || audit[l.id])
      .filter((l) => !q || l.name.toLowerCase().includes(q) || l.username.toLowerCase().includes(q) || l.origin.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [data.logins, query, view, audit])

  const passkeys = useMemo(() => {
    const q = query.trim().toLowerCase()
    return [...data.passkeys]
      .filter((p) => !q || p.rpName.toLowerCase().includes(q) || p.userName.toLowerCase().includes(q) || p.rpId.includes(q))
      .sort((a, b) => a.rpName.localeCompare(b.rpName))
  }, [data.passkeys, query])

  const items: (LoginSummary | PasskeySummary)[] = view === 'passkeys' ? passkeys : logins
  // keep a sensible item selected as the list changes
  useEffect(() => {
    if (!items.some((i) => i.id === selected)) setSelected(items[0]?.id ?? null)
  }, [items, selected])
  useEffect(() => setRevealed(null), [selected])

  const login = view !== 'passkeys' ? logins.find((l) => l.id === selected) : undefined
  const passkey = view === 'passkeys' ? passkeys.find((p) => p.id === selected) : undefined

  const openAdd = (): void => {
    setDraft({ ...EMPTY })
    setDraftErr(null)
    setShowDraftPw(false)
  }
  const openEdit = (l: LoginSummary): Promise<void> =>
    run(async () => {
      const password = await api.invoke('pm:reveal', l.id)
      setDraft({ id: l.id, url: l.origin, username: l.username, password, name: l.name, note: l.note })
      setDraftErr(null)
      setShowDraftPw(false)
    })

  const saveDraft = async (): Promise<void> => {
    if (!draft) return
    if (!draft.url.trim() || !draft.password) return setDraftErr('Website and password are required')
    const d = draft
    const write = async (): Promise<void> => {
      if (d.id) await api.invoke('pm:update', d.id, { url: d.url, username: d.username, password: d.password, name: d.name, note: d.note })
      else await api.invoke('pm:add', { url: d.url, username: d.username, password: d.password, name: d.name, note: d.note })
    }
    try {
      await write()
      setDraft(null)
    } catch (e) {
      const m = clean(e)
      if (/PIN/.test(m)) {
        setDraft(null)
        setPinValue('')
        setPinErr(null)
        setNeedPin(() => write)
      } else setDraftErr(m)
    }
  }

  if (!status || !pin) return <div className="pp-root" />

  const unavailable = !status.available || status.incognito

  if (unavailable) {
    return (
      <div className="pp-root">
        <div className="pp-gate">
          <div className="pp-logo big">
            <Icon name="key" size={30} />
          </div>
          <h1>{status.incognito ? 'Not available in private windows' : 'Turn on the PIN lock first'}</h1>
          <p>
            {status.incognito
              ? 'Private windows never save or fill passwords.'
              : 'Your passwords and passkeys are encrypted with a key that your PIN unlocks, so the manager stays off until a PIN lock is set.'}
          </p>
          {!status.incognito && (
            <button className="btn primary" onClick={() => void api.invoke('tabs:new', 'browser://settings#security')}>
              Open settings
            </button>
          )}
        </div>
      </div>
    )
  }

  const nav = (id: View, label: string, icon: IconName, count: number, warn = false): ReactElement => (
    <button className={`pp-nav ${view === id ? 'on' : ''}`} onClick={() => setView(id)}>
      <Icon name={icon} size={17} />
      <span className="grow">{label}</span>
      <span className={`pp-count ${warn && count ? 'warn' : ''}`}>{count}</span>
    </button>
  )

  const strength = (id: string): ReactElement | null => {
    const i = audit[id]
    if (!i) return null
    return (
      <div className="pp-alert">
        <Icon name="warn" size={18} />
        <div>
          <b>{i.includes('weak') && i.includes('reused') ? 'Weak and reused password' : i.includes('weak') ? 'Weak password' : 'Reused password'}</b>
          <div>
            {i.includes('weak') && 'It is short, common or predictable. '}
            {i.includes('reused') && 'The same password protects more than one login, so one leak exposes them all. '}
            Edit this login and use “Generate” for a strong one.
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="pp-root">
      <div className="pp">
        {/* ───────── sidebar ───────── */}
        <aside className="pp-side">
          <div className="pp-brand">
            <div className="pp-logo">
              <Icon name="key" size={18} />
            </div>
            <span>Passwords</span>
          </div>
          <button className="pp-new" onClick={openAdd}>
            <Icon name="plus" size={16} /> New login
          </button>
          <nav>
            {nav('logins', 'Logins', 'lock', data.logins.length)}
            {nav('passkeys', 'Passkeys', 'key', data.passkeys.length)}
            {nav('issues', 'Needs attention', 'warn', issueCount, true)}
          </nav>

          {data.neverSave.length > 0 && (
            <div className="pp-never">
              <div className="pp-side-title">Never saved for</div>
              {data.neverSave.map((s) => (
                <button key={s} className="pp-chip" title="Offer to save here again" onClick={() => void api.invoke('pm:neverSave:remove', s)}>
                  {s} <Icon name="close" size={12} />
                </button>
              ))}
            </div>
          )}

          <div className="pp-spacer" />
          <div className="pp-side-actions">
            <button
              className="pp-link"
              onClick={() =>
                void run(async () => {
                  const r = await api.invoke('pm:import')
                  if (r) flash(`Imported ${r.added} login${r.added === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} skipped` : ''}`)
                })
              }
            >
              Import from CSV…
            </button>
            <button
              className="pp-link"
              title="Saves every password as plain text"
              onClick={() =>
                void run(async () => {
                  if (await api.invoke('pm:export')) flash('Exported. That file is not encrypted: delete it when done.')
                })
              }
            >
              Export to CSV…
            </button>
          </div>
          <button
            className={`pp-lock ${status.unlocked ? 'open' : ''}`}
            title={status.unlocked ? 'Lock now' : 'Enter your PIN to see and edit passwords'}
            onClick={() => (status.unlocked ? void api.invoke('pm:lock').then(load) : (setPinValue(''), setPinErr(null), setNeedPin(() => async () => undefined)))}
          >
            <Icon name={status.unlocked ? 'unlock' : 'lock'} size={15} />
            {status.unlocked ? 'Unlocked · lock now' : 'Locked · unlock'}
          </button>
        </aside>

        {/* ───────── list ───────── */}
        <section className="pp-list">
          <div className="pp-search">
            <Icon name="search" size={16} />
            <input placeholder={view === 'passkeys' ? 'Search passkeys' : 'Search logins'} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {view === 'issues' && (weak > 0 || reused > 0) && (
            <div className="pp-hint">
              {[weak ? `${weak} weak` : '', reused ? `${reused} reused` : ''].filter(Boolean).join(' · ')} · checked on this computer only
            </div>
          )}
          <div className="pp-items">
            {items.length === 0 && (
              <div className="pp-empty">
                {view === 'passkeys'
                  ? 'No passkeys yet. When a site offers to create a passkey, choose this browser.'
                  : view === 'issues'
                    ? 'Nothing needs attention. Your passwords look strong and unique.'
                    : query
                      ? 'No matches.'
                      : 'No saved logins yet. Sign in to a site and you’ll be offered to save it.'}
              </div>
            )}
            {items.map((it) => {
              const isPk = 'rpId' in it
              const title = isPk ? it.rpName : it.name
              const sub = isPk ? it.displayName || it.userName : it.username || '(no username)'
              return (
                <button key={it.id} className={`pp-item ${it.id === selected ? 'on' : ''}`} onClick={() => setSelected(it.id)}>
                  <Avatar seed={isPk ? it.rpId : hostOf((it as LoginSummary).origin)} label={title} icon={isPk ? 'key' : undefined} />
                  <div className="pp-item-text">
                    <div className="pp-item-title">{title}</div>
                    <div className="pp-item-sub">{sub}</div>
                  </div>
                  {!isPk && audit[it.id] && <Icon name="warn" size={15} />}
                </button>
              )
            })}
          </div>
        </section>

        {/* ───────── detail ───────── */}
        <section className="pp-detail">
          {note && <div className="pp-toast">{note}</div>}
          {!login && !passkey && (
            <div className="pp-none">
              <div className="pp-logo big">
                <Icon name="key" size={30} />
              </div>
              <div>Select an item to see its details</div>
            </div>
          )}

          {login && (
            <div className="pp-card-wrap" key={login.id}>
              <header className="pp-head">
                <Avatar seed={hostOf(login.origin)} label={login.name} size={60} />
                <div className="pp-head-text">
                  <h2>{login.name}</h2>
                  <div className="pp-host">{hostOf(login.origin)}</div>
                </div>
                <button className="btn" onClick={() => void openEdit(login)}>
                  <Icon name="edit" size={15} /> Edit
                </button>
                <button className="btn danger-ghost" onClick={() => setConfirmDel({ kind: 'login', id: login.id, name: login.name })}>
                  <Icon name="trash" size={15} /> Delete
                </button>
              </header>

              {strength(login.id)}

              <div className="pp-fields">
                <Field label="Username" actions={<IconBtn icon="copy" title="Copy username" onClick={() => void run(async () => (await api.invoke('pm:copyUsername', login.id), flash('Username copied')))} />}>
                  {login.username || <span className="dim">(none)</span>}
                </Field>
                <Field
                  label="Password"
                  actions={
                    <>
                      <IconBtn
                        icon={revealed ? 'eyeOff' : 'eye'}
                        title={revealed ? 'Hide password' : 'Show password'}
                        onClick={() => (revealed ? setRevealed(null) : void run(async () => setRevealed(await api.invoke('pm:reveal', login.id))))}
                      />
                      <IconBtn icon="copy" title="Copy password (clears in 30 seconds)" onClick={() => void run(async () => (await api.invoke('pm:copy', login.id), flash('Password copied. The clipboard clears in 30 seconds.')))} />
                    </>
                  }
                >
                  {revealed ? <span className="mono">{revealed}</span> : <span className="dots">••••••••••••</span>}
                </Field>
                <Field label="Website" actions={<IconBtn icon="external" title="Open website" onClick={() => void api.invoke('tabs:new', login.origin)} />}>
                  {login.origin}
                </Field>
                {login.note && <Field label="Note">{login.note}</Field>}
              </div>

              <div className="pp-meta">
                <span>Created {when(login.createdAt)}</span>
                <span>Modified {when(login.updatedAt)}</span>
                <span>Last used {when(login.lastUsedAt)}</span>
              </div>
            </div>
          )}

          {passkey && (
            <div className="pp-card-wrap" key={passkey.id}>
              <header className="pp-head">
                <Avatar seed={passkey.rpId} label={passkey.rpName} size={60} icon="key" />
                <div className="pp-head-text">
                  <h2>{passkey.rpName}</h2>
                  <div className="pp-host">Passkey</div>
                </div>
                <button className="btn danger-ghost" onClick={() => setConfirmDel({ kind: 'passkey', id: passkey.id, name: passkey.rpName })}>
                  <Icon name="trash" size={15} /> Delete
                </button>
              </header>
              <div className="pp-fields">
                <Field label="Account">{passkey.displayName || passkey.userName}</Field>
                {passkey.displayName && passkey.displayName !== passkey.userName && <Field label="Username">{passkey.userName}</Field>}
                <Field label="Website">{passkey.rpId}</Field>
              </div>
              <div className="pp-alert info">
                <Icon name="info" size={18} />
                <div>This passkey only exists in this browser and profile. Signing in with it asks for your PIN. Delete it only after you can sign in another way, or you may lose access to the account.</div>
              </div>
              <div className="pp-meta">
                <span>Created {when(passkey.createdAt)}</span>
                <span>Last used {when(passkey.lastUsedAt)}</span>
              </div>
            </div>
          )}
        </section>
      </div>

      {draft && (
        <Modal title={draft.id ? 'Edit login' : 'New login'} onClose={() => setDraft(null)} onSubmit={() => void saveDraft()} error={draftErr}>
          <input className="field" placeholder="Website (e.g. example.com)" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
          <input className="field" placeholder="Username or email" value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })} style={{ marginTop: 8 }} />
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input className="field" style={{ flex: 1 }} type={showDraftPw ? 'text' : 'password'} placeholder="Password" value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} />
            <button type="button" className="btn" onClick={() => setShowDraftPw((v) => !v)}>
              {showDraftPw ? 'Hide' : 'Show'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void api.invoke('pm:generate', { length: 20 }).then((pw) => {
                  setDraft({ ...draft, password: pw })
                  setShowDraftPw(true)
                })
              }
            >
              Generate
            </button>
          </div>
          <input className="field" placeholder="Name (optional)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} style={{ marginTop: 8 }} />
          <textarea className="field" placeholder="Note (optional)" value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} style={{ marginTop: 8, minHeight: 60, height: 'auto' }} />
        </Modal>
      )}

      {confirmDel && (
        <Modal
          title={confirmDel.kind === 'login' ? 'Delete this login?' : 'Delete this passkey?'}
          onClose={() => setConfirmDel(null)}
          onSubmit={() => {
            const c = confirmDel
            setConfirmDel(null)
            void run(() => api.invoke(c.kind === 'login' ? 'pm:remove' : 'pm:passkey:remove', c.id))
          }}
          submitLabel="Delete"
          danger
        >
          <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 6px' }}>
            “{confirmDel.name}” will be removed from this browser. This can’t be undone.
          </p>
        </Modal>
      )}

      {needPin && (
        <Modal title="Enter your PIN" onClose={() => setNeedPin(null)} onSubmit={() => void submitPin()} submitLabel="Continue" error={pinErr}>
          <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 10px' }}>Your PIN is needed to see or change saved passwords. It’s remembered for 5 idle minutes.</p>
          <input className="field" type="password" inputMode="numeric" maxLength={8} placeholder="PIN" value={pinValue} onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ''))} />
        </Modal>
      )}
    </div>
  )
}
