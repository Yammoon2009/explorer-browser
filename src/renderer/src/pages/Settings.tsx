import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { DEFAULT_SETTINGS, FILTER_LISTS, SEARCH_ENGINES, type AdblockStatus, type PinStatus, type Profile, type UpdateStatus, type Settings as SettingsT } from '@shared/types'
import { Icon, type IconName } from '../components/Icons'
import { ColorPicker, Modal, SWATCHES, Switch } from '../components/Modal'
import { RecoveryCodeView } from '../components/Recovery'
import { api, useData, useToast } from '../hooks'

const SECTIONS: { id: string; label: string; icon: IconName }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'privacy', label: 'Privacy & ad blocking', icon: 'shieldCheck' },
  { id: 'downloads', label: 'Downloads', icon: 'download' },
  { id: 'profiles', label: 'Profiles', icon: 'user' },
  { id: 'passwords', label: 'Passwords', icon: 'key' },
  { id: 'security', label: 'PIN lock', icon: 'lock' },
  { id: 'about', label: 'About', icon: 'info' }
]

function Row({ label, desc, children }: { label: string; desc?: string; children?: ReactNode }): ReactElement {
  return (
    <div className="row">
      <div className="grow">
        <div className="label">{label}</div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      {children}
    </div>
  )
}

export function Settings(): ReactElement {
  const settings = useData<SettingsT>(['settings'], () => api.invoke('settings:get'), DEFAULT_SETTINGS)
  const [section, setSection] = useState(() => (SECTIONS.some((s) => s.id === location.hash.slice(1)) ? location.hash.slice(1) : 'general'))
  const [toast, showToast] = useToast()

  useEffect(() => {
    document.title = 'Settings'
    const onHash = (): void => {
      const h = location.hash.slice(1)
      if (SECTIONS.some((s) => s.id === h)) setSection(h)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const set = (patch: Partial<SettingsT>): void => void api.invoke('settings:set', patch)

  return (
    <div className="page settings-layout">
      <nav className="side">
        <h1>Settings</h1>
        {SECTIONS.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className={section === s.id ? 'sel' : ''}
            onClick={(e) => {
              e.preventDefault()
              history.replaceState(null, '', `#${s.id}`)
              setSection(s.id)
            }}
          >
            <Icon name={s.icon} size={16} /> {s.label}
          </a>
        ))}
      </nav>
      <main className="settings-main">
        {section === 'general' && <General s={settings} set={set} />}
        {section === 'privacy' && <Privacy s={settings} set={set} toast={showToast} />}
        {section === 'downloads' && <Downloads s={settings} set={set} />}
        {section === 'profiles' && <Profiles toast={showToast} />}
        {section === 'passwords' && <PasswordSettings s={settings} set={set} />}
        {section === 'security' && <Security toast={showToast} />}
        {section === 'about' && <About s={settings} set={set} />}
      </main>
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

type SectionProps = { s: SettingsT; set: (p: Partial<SettingsT>) => void }

function General({ s, set }: SectionProps): ReactElement {
  return (
    <>
      <h1>General</h1>
      <div className="card">
        <Row label="Theme" desc="Applies to the browser and to sites that follow your system theme">
          <select className="field" value={s.theme} onChange={(e) => set({ theme: e.target.value as SettingsT['theme'] })}>
            <option value="system">Match system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Row>
        <Row label="Default search engine" desc="Used when you type something other than an address">
          <select className="field" value={s.searchEngine} onChange={(e) => set({ searchEngine: e.target.value })}>
            {SEARCH_ENGINES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Show bookmarks bar">
          <Switch on={s.showBookmarksBar} onChange={(v) => set({ showBookmarksBar: v })} />
        </Row>
      </div>
      <h2>On startup</h2>
      <div className="card">
        <Row label="When Photos starts">
          <select className="field" value={s.startup} onChange={(e) => set({ startup: e.target.value as SettingsT['startup'] })}>
            <option value="newtab">Open the New Tab page</option>
            <option value="homepage">Open the home page</option>
            <option value="restore">Continue where I left off</option>
          </select>
        </Row>
        <HomepageRow value={s.homepage} onSave={(v) => set({ homepage: v })} />
      </div>
    </>
  )
}

function HomepageRow({ value, onSave }: { value: string; onSave: (v: string) => void }): ReactElement {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return (
    <Row label="Home page" desc="Opened by the Home button. Use browser://newtab for the New Tab page.">
      <input
        className="field"
        style={{ width: 260 }}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v.trim() && v !== value && onSave(v.trim())}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </Row>
  )
}

function Privacy({ s, set, toast }: SectionProps & { toast: (m: string) => void }): ReactElement {
  const status = useData<AdblockStatus | null>(['adblock'], () => api.invoke('adblock:status'), null)
  const [clear, setClear] = useState({ history: true, cache: true, cookies: false, downloads: false })
  const [busy, setBusy] = useState(false)

  const statusText = !status
    ? ''
    : status.loading
      ? 'Updating filter lists…'
      : status.ready
        ? `Active${status.lastUpdated ? ` · updated ${new Date(status.lastUpdated).toLocaleString()}` : ''}`
        : status.error
          ? `Could not download lists: ${status.error}`
          : 'Waiting for filter lists…'

  return (
    <>
      <h1>Privacy &amp; ad blocking</h1>
      <div className="card">
        <Row label="Block ads and trackers" desc="Blocks requests and hides page elements using EasyList and AdGuard filter lists">
          <Switch on={s.adblockEnabled} onChange={(v) => set({ adblockEnabled: v })} />
        </Row>
        <Row label="Status" desc={statusText}>
          <span className={`badge ${status?.ready ? 'ok' : status?.error ? 'warn' : ''}`}>{(status?.totalBlocked ?? 0).toLocaleString()} blocked</span>
          <button className="btn" disabled={status?.loading} onClick={() => void api.invoke('adblock:refresh').then(() => toast('Filter lists updated'))}>
            <Icon name="refresh" /> Update now
          </button>
        </Row>
      </div>

      <h2>Filter lists</h2>
      <div className="card">
        {FILTER_LISTS.map((l) => (
          <Row key={l.id} label={l.name} desc={l.description}>
            <Switch on={!!s.adblockLists[l.id]} disabled={!s.adblockEnabled} onChange={(v) => set({ adblockLists: { ...s.adblockLists, [l.id]: v } })} />
          </Row>
        ))}
      </div>

      <h2>Sites with ad blocking turned off</h2>
      <div className="card">
        {s.adblockAllowlist.length === 0 && <Row label="None" desc="Use the shield button in the toolbar to turn blocking off for a site." />}
        {s.adblockAllowlist.map((h) => (
          <Row key={h} label={h}>
            <button className="btn" onClick={() => set({ adblockAllowlist: s.adblockAllowlist.filter((x) => x !== h) })}>
              Remove
            </button>
          </Row>
        ))}
      </div>

      <h2>Privacy</h2>
      <div className="card">
        <Row label="Send “Do Not Track” and Global Privacy Control" desc="Asks sites not to sell or share your data">
          <Switch on={s.sendDoNotTrack} onChange={(v) => set({ sendDoNotTrack: v })} />
        </Row>
      </div>

      <h2>Clear browsing data</h2>
      <div className="card">
        {(
          [
            ['history', 'Browsing history'],
            ['downloads', 'Download list'],
            ['cookies', 'Cookies and site data'],
            ['cache', 'Cached images and files']
          ] as const
        ).map(([k, label]) => (
          <Row key={k} label={label}>
            <Switch on={clear[k]} onChange={(v) => setClear({ ...clear, [k]: v })} />
          </Row>
        ))}
        <Row label="This clears data for the current profile only.">
          <button
            className="btn danger"
            disabled={busy || !Object.values(clear).some(Boolean)}
            onClick={async () => {
              setBusy(true)
              await api.invoke('data:clear', clear)
              setBusy(false)
              toast('Browsing data cleared')
            }}
          >
            Clear data
          </button>
        </Row>
      </div>
    </>
  )
}

function Downloads({ s, set }: SectionProps): ReactElement {
  const [path, setPath] = useState(s.downloadPath)
  useEffect(() => setPath(s.downloadPath), [s.downloadPath])
  return (
    <>
      <h1>Downloads</h1>
      <div className="card">
        <Row label="Download folder" desc="Leave empty to use your system Downloads folder">
          <input
            className="field"
            style={{ width: 280 }}
            placeholder="Default Downloads folder"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onBlur={() => path !== s.downloadPath && set({ downloadPath: path.trim() })}
          />
        </Row>
        <Row label="Ask where to save each file">
          <Switch on={s.askDownloadLocation} onChange={(v) => set({ askDownloadLocation: v })} />
        </Row>
      </div>
    </>
  )
}

function Profiles({ toast }: { toast: (m: string) => void }): ReactElement {
  const data = useData(['profiles'], () => api.invoke('profiles:list'), { profiles: [] as Profile[], currentId: '' })
  const [edit, setEdit] = useState<{ id?: string; name: string; color: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    if (!edit) return
    if (!edit.name.trim()) return setError('Enter a name')
    if (edit.id) await api.invoke('profiles:update', edit.id, { name: edit.name, color: edit.color })
    else await api.invoke('profiles:create', edit.name, edit.color)
    setEdit(null)
    setError(null)
  }

  return (
    <>
      <div className="page-head">
        <h1>Profiles</h1>
        <button className="btn primary" onClick={() => setEdit({ name: '', color: SWATCHES[data.profiles.length % SWATCHES.length] })}>
          <Icon name="plus" /> Add profile
        </button>
      </div>
      <p style={{ color: 'var(--text-dim)', marginTop: -8 }}>
        Each profile keeps its own cookies, logins, history, bookmarks and downloads, so you can stay signed in to different accounts side by side.
      </p>
      <div className="card">
        {data.profiles.map((p) => (
          <div className="row" key={p.id}>
            <span className="avatar" style={{ background: p.color, width: 34, height: 34, fontSize: 15 }}>
              {(p.name[0] ?? '?').toUpperCase()}
            </span>
            <div className="grow">
              <div className="label">
                {p.name} {p.id === data.currentId && <span className="badge ok">This window</span>}
              </div>
            </div>
            <button className="btn" onClick={() => void api.invoke('profiles:open', p.id)}>
              <Icon name="window" /> Open window
            </button>
            <button className="icon-btn" title="Edit" onClick={() => setEdit({ id: p.id, name: p.name, color: p.color })}>
              <Icon name="edit" />
            </button>
            {p.id !== 'default' && (
              <button
                className="icon-btn"
                title="Delete profile"
                onClick={async () => {
                  if (!confirm(`Delete profile “${p.name}” and all of its data?`)) return
                  try {
                    await api.invoke('profiles:delete', p.id)
                  } catch (e) {
                    toast(String((e as Error).message).replace(/^Error invoking remote method '[^']+': Error: /, ''))
                  }
                }}
              >
                <Icon name="trash" />
              </button>
            )}
          </div>
        ))}
      </div>
      {edit && (
        <Modal
          title={edit.id ? 'Edit profile' : 'New profile'}
          onClose={() => {
            setEdit(null)
            setError(null)
          }}
          onSubmit={() => void save()}
          error={error}
        >
          <input className="field" placeholder="Profile name" maxLength={40} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <ColorPicker value={edit.color} onChange={(color) => setEdit({ ...edit, color })} />
        </Modal>
      )}
    </>
  )
}

type PinDialog = null | 'set' | 'change' | 'disable' | 'newcode'

function PasswordSettings({ s, set }: SectionProps): ReactElement {
  return (
    <>
      <h1>Passwords</h1>
      <div className="card">
        <Row label="Offer to save passwords" desc="After you sign in to a site, ask whether to keep the login.">
          <Switch on={s.passwordsOffer} onChange={(v) => set({ passwordsOffer: v })} />
        </Row>
        <Row label="Suggest saved logins" desc="Show your saved accounts under the username and password fields. Nothing is filled until you click one.">
          <Switch on={s.passwordsAutofill} onChange={(v) => set({ passwordsAutofill: v })} />
        </Row>
        <Row label="Use passkeys" desc="Let sites create and use passkeys stored in this browser. Using one asks for your PIN.">
          <Switch on={s.passkeysEnabled} onChange={(v) => set({ passkeysEnabled: v })} />
        </Row>
        <Row label="Manage saved passwords and passkeys">
          <button className="btn" onClick={() => void api.invoke('tabs:new', 'browser://passwords')}>
            Open
          </button>
        </Row>
      </div>
    </>
  )
}

function Security({ toast }: { toast: (m: string) => void }): ReactElement {
  const [status, setStatus] = useState<PinStatus>({ enabled: false, needsSetup: false, hasRecovery: false })
  const [dialog, setDialog] = useState<PinDialog>(null)
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState<string | null>(null)

  const refresh = (): void => void api.invoke('pin:status').then(setStatus)
  useEffect(refresh, [])

  const close = (): void => {
    setDialog(null)
    setCur('')
    setNext('')
    setAgain('')
    setError(null)
  }

  const submit = async (): Promise<void> => {
    if (dialog === 'disable') {
      const r = await api.invoke('pin:disable', cur)
      if (!r.ok) return setError(r.error ?? 'Incorrect PIN')
      toast('PIN lock turned off')
      refresh()
      return close()
    }
    if (dialog === 'newcode') {
      const r = await api.invoke('pin:newRecovery', cur)
      if (!r.ok) return setError(r.error ?? 'Incorrect PIN')
      close()
      refresh()
      return setShown(r.recoveryCode ?? null)
    }
    if (!/^\d{4,8}$/.test(next)) return setError('The PIN must be 4 to 8 digits')
    if (next !== again) return setError('The PINs do not match')
    const r = await api.invoke('pin:set', next, dialog === 'change' ? cur : undefined)
    if (!r.ok) return setError(r.error ?? 'Could not set PIN')
    toast(dialog === 'change' ? 'PIN changed' : 'PIN lock turned on')
    const wasChange = dialog === 'change'
    close()
    refresh()
    if (!wasChange && r.recoveryCode) setShown(r.recoveryCode)
  }

  const pinField = (value: string, set: (v: string) => void, placeholder: string): ReactElement => (
    <input className="field" type="password" inputMode="numeric" maxLength={8} placeholder={placeholder} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ''))} />
  )

  return (
    <>
      <h1>PIN lock</h1>
      <div className="card">
        <Row label="Require a PIN to open Photos" desc="You'll be asked for the PIN every time the app starts, before any tabs are shown.">
          <span className={`badge ${status.enabled ? 'ok' : ''}`}>{status.enabled ? 'On' : 'Off'}</span>
          {status.enabled ? (
            <>
              <button className="btn" onClick={() => setDialog('change')}>
                Change PIN
              </button>
              <button className="btn danger" onClick={() => setDialog('disable')}>
                Turn off
              </button>
            </>
          ) : (
            <button className="btn primary" onClick={() => setDialog('set')}>
              Set PIN
            </button>
          )}
        </Row>
        {status.enabled && (
          <Row label="Recovery code" desc={status.hasRecovery ? 'Lets you reset a forgotten PIN from the lock screen. Generating a new code invalidates the old one.' : 'No recovery code yet. Without one, a forgotten PIN cannot be reset from the lock screen.'}>
            <span className={`badge ${status.hasRecovery ? 'ok' : 'warn'}`}>{status.hasRecovery ? 'Set' : 'Missing'}</span>
            <button className="btn" onClick={() => setDialog('newcode')}>
              {status.hasRecovery ? 'Generate new code' : 'Create code'}
            </button>
          </Row>
        )}
      </div>
      <p style={{ color: 'var(--text-dim)', lineHeight: 1.5 }}>
        The PIN and recovery code are stored only as salted hashes, and repeated wrong attempts are rate-limited. They control access to the app itself; they do not encrypt your profile files on disk.
      </p>

      {dialog && (
        <Modal
          title={dialog === 'set' ? 'Set a PIN' : dialog === 'change' ? 'Change PIN' : dialog === 'newcode' ? 'New recovery code' : 'Turn off PIN lock'}
          onClose={close}
          onSubmit={() => void submit()}
          submitLabel={dialog === 'disable' ? 'Turn off' : dialog === 'newcode' ? 'Continue' : 'Save'}
          danger={dialog === 'disable'}
          error={error}
        >
          {dialog !== 'set' && pinField(cur, setCur, 'Current PIN')}
          {(dialog === 'set' || dialog === 'change') && (
            <>
              {pinField(next, setNext, 'New PIN (4–8 digits)')}
              {pinField(again, setAgain, 'Repeat new PIN')}
            </>
          )}
        </Modal>
      )}

      {shown && (
        <div className="modal-bg">
          <div className="modal">
            <h2>Save your recovery code</h2>
            <RecoveryCodeView code={shown} onDone={() => setShown(null)} doneLabel="Done" />
          </div>
        </div>
      )}
    </>
  )
}

function updateLine(u: UpdateStatus): string {
  switch (u.state) {
    case 'checking':
      return 'Checking for updates…'
    case 'none':
      return 'You’re up to date.'
    case 'available':
      return `Version ${u.version} is available.`
    case 'downloading':
      return `Downloading version ${u.version}… ${u.percent ?? 0}%`
    case 'ready':
      return `Version ${u.version} is ready. It installs the next time Photos closes, or restart now.`
    case 'error':
      return `Couldn’t check for updates${u.error ? `: ${u.error}` : '.'}`
    case 'unsupported':
      return u.reason === 'portable' ? 'The portable version can’t update itself. Download the new version from GitHub Releases.' : 'Updates only work in the installed app.'
    default:
      return 'Updates are checked when you press the button.'
  }
}

function About({ s, set }: { s: SettingsT; set: (p: Partial<SettingsT>) => void }): ReactElement {
  const upd = useData<UpdateStatus>(['updater'], () => api.invoke('updater:status'), { state: 'idle', currentVersion: '', releasesUrl: '' })
  const busy = upd.state === 'checking' || upd.state === 'downloading'
  return (
    <>
      <h1>About</h1>
      <h2>Updates</h2>
      <div className="card">
        <Row label={`Photos ${upd.currentVersion}`} desc={updateLine(upd)}>
          {upd.state === 'available' && (
            <button className="btn primary" onClick={() => void api.invoke('updater:download')}>
              Download
            </button>
          )}
          {upd.state === 'ready' && (
            <button className="btn primary" onClick={() => void api.invoke('updater:install')}>
              Restart to update
            </button>
          )}
          {upd.state === 'unsupported' && upd.reason === 'portable' && (
            <button className="btn" onClick={() => void api.invoke('tabs:new', upd.releasesUrl)}>
              Open releases
            </button>
          )}
          {upd.state !== 'unsupported' && upd.state !== 'ready' && (
            <button className="btn" disabled={busy} onClick={() => void api.invoke('updater:check')}>
              Check for updates
            </button>
          )}
        </Row>
        <Row label="Download updates automatically" desc="Off by default. When on, Photos checks GitHub every few hours, downloads new versions in the background and installs them the next time you close it. Checking contacts github.com.">
          <Switch on={s.autoUpdate} disabled={upd.state === 'unsupported'} onChange={(v) => set({ autoUpdate: v })} />
        </Row>
      </div>
      <div className="card">
        <Row label="Photos" desc="A Chromium-based browser built with Electron, React and TypeScript." />
        <Row label="Ad blocking" desc="Powered by the Ghostery adblocker engine with EasyList and AdGuard filter lists." />
        <Row label="Extensions" desc="Chrome Web Store extensions are not supported in this browser." />
      </div>
      <h2>Keyboard shortcuts</h2>
      <div className="card">
        {[
          ['New tab / close tab', 'Ctrl+T / Ctrl+W'],
          ['Reopen closed tab', 'Ctrl+Shift+T'],
          ['Next / previous tab', 'Ctrl+Tab / Ctrl+Shift+Tab'],
          ['Focus address bar', 'Ctrl+L'],
          ['Bookmark page', 'Ctrl+D'],
          ['Find in page', 'Ctrl+F'],
          ['History / Downloads', 'Ctrl+H / Ctrl+J'],
          ['New private window', 'Ctrl+Shift+N'],
          ['Developer tools', 'F12']
        ].map(([a, b]) => (
          <Row key={a} label={a}>
            <span className="badge">{b}</span>
          </Row>
        ))}
      </div>
    </>
  )
}
