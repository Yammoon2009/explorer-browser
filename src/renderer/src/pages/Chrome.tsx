import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { DEFAULT_SETTINGS, type AdblockStatus, type Bookmark, type DownloadEntry, type FindResult, type Settings, type Suggestion, type TabInfo, type UpdateStatus, type WindowState } from '@shared/types'
import { PmPasskeyCard, PmSaveCard, usePmPrompt } from '../components/PmPrompt'
import { Icon, type IconName } from '../components/Icons'
import { Tile } from '../components/Tile'
import { api, tileColor, useData } from '../hooks'

type Popup = null | { kind: 'menu' } | { kind: 'profile' } | { kind: 'shield' } | { kind: 'folder'; id: string; x: number }

const isWin = api.platform === 'win32'

const EMPTY_STATE: WindowState = {
  tabs: [],
  activeId: null,
  profileId: 'default',
  profileName: '',
  profileColor: '#4f8cff',
  incognito: false,
  fullscreen: false,
  bookmarked: false,
  adblockEnabled: true,
  adblockGlobal: true
}

export function Chrome(): ReactElement {
  const [state, setState] = useState<WindowState>(EMPTY_STATE)
  const [popup, setPopup] = useState<Popup>(null)
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const mainRef = useRef<HTMLDivElement>(null)

  const settings = useData<Settings>(['settings'], () => api.invoke('settings:get'), DEFAULT_SETTINGS)
  const bookmarks = useData<Bookmark[]>(['bookmarks'], () => api.invoke('bookmarks:list'), [])
  const downloads = useData<DownloadEntry[]>(['downloads'], () => api.invoke('downloads:list'), [])

  useEffect(() => {
    document.body.classList.add('chrome-page')
    void api.invoke('state:get').then(setState)
    const offState = api.on('state', setState)
    const offFind = api.on('open-find', () => setFindOpen(true))
    return () => {
      offState()
      offFind()
    }
  }, [])

  // tell main how tall the chrome is so the page view can be positioned beneath it
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    const report = (): void => void api.invoke('chrome:setHeight', Math.ceil(el.getBoundingClientRect().height))
    const ro = new ResizeObserver(report)
    ro.observe(el)
    report()
    return () => ro.disconnect()
  }, [])

  const pm = usePmPrompt()
  const expanded = popup !== null || suggestOpen || pm.open
  useEffect(() => {
    void api.invoke('chrome:setExpanded', expanded)
  }, [expanded])

  const closeAll = useCallback(() => {
    setPopup(null)
    setSuggestOpen(false)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeAll()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', closeAll)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', closeAll)
    }
  }, [closeAll])

  const active = state.tabs.find((t) => t.id === state.activeId)
  const downloading = downloads.some((d) => d.state === 'progressing')
  const showBar = settings.showBookmarksBar && !state.fullscreen

  return (
    <div className="chrome-root" onContextMenu={(e) => e.preventDefault()}>
      <div className="chrome-main" ref={mainRef}>
        <TabStrip state={state} />
        <div className="toolbar">
          <button className="icon-btn" title="Back (Alt+Left)" disabled={!active?.canGoBack} onClick={() => void api.invoke('nav:back')}>
            <Icon name="back" size={17} />
          </button>
          <button className="icon-btn" title="Forward (Alt+Right)" disabled={!active?.canGoForward} onClick={() => void api.invoke('nav:forward')}>
            <Icon name="forward" size={17} />
          </button>
          <button
            className="icon-btn"
            title={active?.loading ? 'Stop loading' : 'Reload (Ctrl+R)'}
            onClick={() => void (active?.loading ? api.invoke('nav:stop') : api.invoke('nav:reload'))}
          >
            <Icon name={active?.loading ? 'stop' : 'reload'} size={17} />
          </button>
          <button className="icon-btn" title="Home (Alt+Home)" onClick={() => void api.invoke('nav:home')}>
            <Icon name="home" size={17} />
          </button>
          <AddressBar tab={active} state={state} onSuggestOpen={setSuggestOpen} suggestOpen={suggestOpen} onFocusClose={() => setPopup(null)} />
          <button
            className="icon-btn"
            title={state.adblockEnabled ? 'Ad blocking is on for this site' : 'Ad blocking is off for this site'}
            onClick={() => setPopup(popup?.kind === 'shield' ? null : { kind: 'shield' })}
          >
            <Icon name={state.adblockEnabled ? 'shieldCheck' : 'shieldOff'} size={18} />
            {state.adblockEnabled && !!active?.blocked && <span className="dot">{active.blocked > 99 ? '99+' : active.blocked}</span>}
          </button>
          <button className="icon-btn" title="Downloads (Ctrl+J)" onClick={() => void api.invoke('tabs:new', 'browser://downloads')}>
            <Icon name="download" size={17} />
            {downloading && <span className="dot" style={{ minWidth: 8, width: 8, height: 8, top: 5, right: 5, padding: 0 }} />}
          </button>
          <button className="icon-btn" title={`Profile: ${state.profileName}`} onClick={() => setPopup(popup?.kind === 'profile' ? null : { kind: 'profile' })}>
            {state.incognito ? (
              <Icon name="incognito" size={18} />
            ) : (
              <span className="avatar" style={{ background: state.profileColor }}>
                {(state.profileName[0] ?? '?').toUpperCase()}
              </span>
            )}
          </button>
          <button className="icon-btn" title="Menu" onClick={() => setPopup(popup?.kind === 'menu' ? null : { kind: 'menu' })}>
            <Icon name="dots" size={20} />
          </button>
        </div>
        {showBar && <BookmarksBar bookmarks={bookmarks} onFolder={(id, x) => setPopup({ kind: 'folder', id, x })} />}
        {findOpen && <FindBar onClose={() => setFindOpen(false)} />}
      </div>

      {expanded && (
        <div
          className="overlay"
          onMouseDown={() => {
            closeAll()
            // clicking the page behind a save offer just puts it away
            if (pm.p && !pm.isPasskey) void pm.answer({ action: 'dismiss' })
          }}
        />
      )}
      <PmSaveCard pm={pm} />
      <PmPasskeyCard pm={pm} />
      {popup?.kind === 'menu' && <MainMenu state={state} settings={settings} onClose={closeAll} onFind={() => setFindOpen(true)} />}
      {popup?.kind === 'profile' && <ProfileMenu state={state} onClose={closeAll} />}
      {popup?.kind === 'shield' && <ShieldPopup state={state} tab={active} onClose={closeAll} />}
      {popup?.kind === 'folder' && <FolderMenu id={popup.id} x={popup.x} bookmarks={bookmarks} onClose={closeAll} />}
    </div>
  )
}

// ───────────────────────────── tabs ─────────────────────────────

function Favicon({ tab }: { tab: TabInfo }): ReactElement {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [tab.favicon])
  if (tab.loading) return <div className="spinner" />
  if (tab.favicon && !failed) return <img className="tab-fav" src={tab.favicon} onError={() => setFailed(true)} draggable={false} />
  const letter = tab.security === 'internal' ? 'M' : (tab.title.replace(/^[^a-z0-9]+/i, '')[0] ?? '·').toUpperCase()
  return (
    <div className="tab-fav-fallback" style={{ background: tab.security === 'internal' ? '#4f8cff' : tileColor(tab.url || tab.title) }}>
      {letter}
    </div>
  )
}

function TabStrip({ state }: { state: WindowState }): ReactElement {
  const [dragId, setDragId] = useState<number | null>(null)
  const [overId, setOverId] = useState<number | null>(null)
  const reset = (): void => {
    setDragId(null)
    setOverId(null)
  }
  return (
    <div className={`tabstrip drag ${isWin ? 'win' : ''}`}>
      <div className="tabs">
        {state.tabs.map((t, i) => (
          <div
            key={t.id}
            className={`tab ${t.id === state.activeId ? 'active' : ''} ${t.pinned ? 'pinned' : ''} ${dragId === t.id ? 'dragging' : ''} ${overId === t.id && dragId !== t.id ? 'dropbefore' : ''}`}
            title={t.title}
            draggable
            onMouseDown={(e) => {
              if (e.button === 0) void api.invoke('tabs:activate', t.id)
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                void api.invoke('tabs:close', t.id)
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              void api.invoke('tabs:contextMenu', t.id)
            }}
            onDragStart={(e) => {
              setDragId(t.id)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', String(t.id))
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setOverId(t.id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragId !== null && dragId !== t.id) void api.invoke('tabs:move', dragId, i)
              reset()
            }}
            onDragEnd={reset}
          >
            <Favicon tab={t} />
            {!t.pinned && <span className="tab-title">{t.title}</span>}
            {!t.pinned && (t.audible || t.muted) && (
              <span className="badge-audio">
                <Icon name={t.muted ? 'mute' : 'speaker'} size={14} />
              </span>
            )}
            <button
              className="tab-close"
              title="Close tab"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void api.invoke('tabs:close', t.id)
              }}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        ))}
      </div>
      <button className="icon-btn sm new-tab-btn" title="New tab (Ctrl+T)" onClick={() => void api.invoke('tabs:new')}>
        <Icon name="plus" size={16} />
      </button>
      <div className="strip-fill" onDoubleClick={() => void 0} />
    </div>
  )
}

// ───────────────────────────── address bar ─────────────────────────────

function pretty(url: string): string {
  if (url === 'browser://newtab') return ''
  return url.replace(/^https:\/\//, '').replace(/^([^/]+)\/$/, '$1')
}

function AddressBar({
  tab,
  state,
  suggestOpen,
  onSuggestOpen,
  onFocusClose
}: {
  tab?: TabInfo
  state: WindowState
  suggestOpen: boolean
  onSuggestOpen: (o: boolean) => void
  onFocusClose: () => void
}): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [draft, setDraft] = useState('')
  const [dirty, setDirty] = useState(false)
  const [items, setItems] = useState<Suggestion[]>([])
  const [sel, setSel] = useState(-1)
  const reqId = useRef(0)

  const shown = dirty ? draft : focused ? (tab?.url === 'browser://newtab' ? '' : (tab?.url ?? '')) : pretty(tab?.url ?? '')

  useEffect(
    () =>
      api.on('focus-address', () => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }),
    []
  )

  // leaving the tab or navigating resets editing
  useEffect(() => {
    setDirty(false)
    setItems([])
    onSuggestOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.activeId, tab?.url])

  useEffect(() => {
    if (!suggestOpen && items.length) setItems([])
  }, [suggestOpen, items.length])

  const onChange = (value: string): void => {
    setDraft(value)
    setDirty(true)
    setSel(-1)
    if (!value.trim()) {
      setItems([])
      onSuggestOpen(false)
      return
    }
    const id = ++reqId.current
    void api.invoke('suggest', value).then((res) => {
      if (id !== reqId.current) return
      setItems(res)
      onSuggestOpen(res.length > 0)
    })
  }

  const submit = (value: string, newTab: boolean): void => {
    onSuggestOpen(false)
    setItems([])
    setDirty(false)
    inputRef.current?.blur()
    void api.invoke('nav:go', value, newTab)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return
      e.preventDefault()
      const next = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length + 1) % (items.length + 1)
      const idx = next === items.length ? -1 : next
      setSel(idx)
      if (idx >= 0) setDraft(items[idx].url ?? items[idx].text)
    } else if (e.key === 'Enter') {
      const s = sel >= 0 ? items[sel] : undefined
      submit(s ? (s.url ?? s.text) : shown, e.altKey)
    } else if (e.key === 'Escape') {
      setDirty(false)
      onSuggestOpen(false)
      inputRef.current?.blur()
    }
  }

  const secIcon: IconName = tab?.security === 'secure' ? 'lock' : tab?.security === 'insecure' ? 'warn' : tab?.security === 'internal' ? 'info' : 'search'

  return (
    <div className={`address ${focused ? 'focused' : ''}`}>
      <span className={`sec ${tab?.security ?? ''}`} title={tab?.security === 'secure' ? 'Connection is secure' : tab?.security === 'insecure' ? 'Connection is not secure' : ''}>
        <Icon name={secIcon} size={15} />
      </span>
      <input
        ref={inputRef}
        value={shown}
        spellCheck={false}
        placeholder="Search or enter address"
        onFocus={(e) => {
          setFocused(true)
          onFocusClose()
          requestAnimationFrame(() => e.target.select())
        }}
        onBlur={() => {
          setFocused(false)
          // let a click on a suggestion register first
          setTimeout(() => onSuggestOpen(false), 120)
        }}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <button
        className="icon-btn sm"
        title={state.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'}
        disabled={!tab || tab.security === 'internal'}
        onClick={() => void api.invoke('bookmarks:toggleCurrent')}
        style={state.bookmarked ? { color: 'var(--accent)' } : undefined}
      >
        <Icon name="star" size={16} fill={state.bookmarked} />
      </button>
      {suggestOpen && items.length > 0 && (
        <div className="suggest" onMouseDown={(e) => e.preventDefault()}>
          {items.map((s, i) => (
            <div key={i} className={`suggest-item ${i === sel ? 'sel' : ''}`} onMouseMove={() => setSel(i)} onClick={() => submit(s.url ?? s.text, false)}>
              <span className="k">
                <Icon name={s.kind === 'bookmark' ? 'star' : s.kind === 'history' ? 'clock' : s.kind === 'url' ? 'globe' : 'search'} size={14} />
              </span>
              <span className="t">{s.kind === 'search' || s.kind === 'url' ? s.text : s.title}</span>
              {s.url && s.kind !== 'url' && <span className="u">{s.url.replace(/^https?:\/\//, '')}</span>}
              {s.kind === 'search' && <span className="u">— search</span>}
              {s.kind === 'url' && <span className="u">— go to {s.url?.replace(/^https?:\/\//, '')}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ───────────────────────────── bookmarks bar ─────────────────────────────

function BookmarksBar({ bookmarks, onFolder }: { bookmarks: Bookmark[]; onFolder: (id: string, x: number) => void }): ReactElement {
  const top = useMemo(() => bookmarks.filter((b) => b.parentId === null), [bookmarks])
  return (
    <div className="bookmarks-bar">
      {top.length === 0 && <span className="bm-empty">Bookmarks you add are shown here. Press Ctrl+D to bookmark a page.</span>}
      {top.map((b) =>
        b.type === 'folder' ? (
          <button key={b.id} className="bm-item" onClick={(e) => onFolder(b.id, e.currentTarget.getBoundingClientRect().left)}>
            <Icon name="folder" size={15} />
            <span>{b.title}</span>
          </button>
        ) : (
          <button
            key={b.id}
            className="bm-item"
            title={`${b.title}\n${b.url}`}
            onClick={() => b.url && void api.invoke('nav:go', b.url, false)}
            onAuxClick={(e) => e.button === 1 && b.url && void api.invoke('nav:go', b.url, true)}
          >
            <Tile url={b.url} title={b.title} size={16} />
            <span>{b.title}</span>
          </button>
        )
      )}
    </div>
  )
}

function FolderMenu({ id, x, bookmarks, onClose }: { id: string; x: number; bookmarks: Bookmark[]; onClose: () => void }): ReactElement {
  const children = bookmarks.filter((b) => b.parentId === id && b.type === 'bookmark')
  return (
    <div className="popup left" style={{ top: 118, left: Math.max(8, x), minWidth: 220 }}>
      {children.length === 0 && <div className="menu-title">Empty folder</div>}
      {children.map((b) => (
        <button
          key={b.id}
          className="menu-item"
          onClick={() => {
            onClose()
            if (b.url) void api.invoke('nav:go', b.url, false)
          }}
        >
          <Tile url={b.url} title={b.title} size={16} />
          <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {b.title}
          </span>
        </button>
      ))}
    </div>
  )
}

// ───────────────────────────── find in page ─────────────────────────────

function FindBar({ onClose }: { onClose: () => void }): ReactElement {
  const ref = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [result, setResult] = useState<FindResult | null>(null)

  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
    const off = api.on('find-result', setResult)
    const reopen = api.on('open-find', () => {
      ref.current?.focus()
      ref.current?.select()
    })
    return () => {
      off()
      reopen()
      void api.invoke('find:stop')
    }
  }, [])

  const search = (t: string, forward: boolean, mc = matchCase): void => {
    void api.invoke('find:start', t, forward, mc)
    if (!t) setResult(null)
  }

  return (
    <div className="findbar">
      <input
        ref={ref}
        type="text"
        placeholder="Find in page"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          search(e.target.value, true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') search(text, !e.shiftKey)
          if (e.key === 'Escape') onClose()
        }}
      />
      <span className="count">{text && result ? `${result.active}/${result.matches}` : ''}</span>
      <button className="icon-btn sm" title="Previous (Shift+Enter)" onClick={() => search(text, false)}>
        <Icon name="up" />
      </button>
      <button className="icon-btn sm" title="Next (Enter)" onClick={() => search(text, true)}>
        <Icon name="down" />
      </button>
      <label>
        <input
          type="checkbox"
          checked={matchCase}
          onChange={(e) => {
            setMatchCase(e.target.checked)
            search(text, true, e.target.checked)
          }}
        />
        Match case
      </label>
      <span style={{ flex: 1 }} />
      <button className="icon-btn sm" title="Close (Esc)" onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  )
}

// ───────────────────────────── menus ─────────────────────────────

function Item({ icon, label, hint, onClick, disabled }: { icon?: IconName; label: string; hint?: ReactNode; onClick: () => void; disabled?: boolean }): ReactElement {
  return (
    <button className="menu-item" onClick={onClick} disabled={disabled}>
      <span style={{ width: 16, display: 'grid', placeItems: 'center' }}>{icon && <Icon name={icon} size={16} />}</span>
      <span className="grow">{label}</span>
      {hint && <span className="hint">{hint}</span>}
    </button>
  )
}

function MainMenu({ state, settings, onClose, onFind }: { state: WindowState; settings: Settings; onClose: () => void; onFind: () => void }): ReactElement {
  const run = (fn: () => unknown) => (): void => {
    onClose()
    void fn()
  }
  const open = (page: string) => run(() => api.invoke('tabs:new', `browser://${page}`))
  const upd = useData<UpdateStatus>(['updater'], () => api.invoke('updater:status'), { state: 'idle', currentVersion: '', releasesUrl: '' })
  return (
    <div className="popup" style={{ width: 300 }}>
      {upd.state === 'ready' && (
        <>
          <Item icon="refresh" label={`Restart to update (${upd.version})`} onClick={run(() => api.invoke('updater:install'))} />
          <div className="menu-sep" />
        </>
      )}
      <Item icon="plus" label="New tab" hint="Ctrl+T" onClick={run(() => api.invoke('tabs:new'))} />
      <Item icon="window" label="New window" hint="Ctrl+N" onClick={run(() => api.invoke('window:new', {}))} />
      <Item icon="incognito" label="New private window" hint="Ctrl+Shift+N" onClick={run(() => api.invoke('window:new', { incognito: true }))} />
      <div className="menu-sep" />
      <Item icon="bookmark" label="Bookmarks" onClick={open('bookmarks')} />
      <Item
        icon="check"
        label="Show bookmarks bar"
        hint={settings.showBookmarksBar ? 'On' : 'Off'}
        onClick={run(() => api.invoke('settings:set', { showBookmarksBar: !settings.showBookmarksBar }))}
      />
      <Item icon="clock" label="History" hint="Ctrl+H" onClick={open('history')} />
      <Item icon="download" label="Downloads" hint="Ctrl+J" onClick={open('downloads')} />
      <Item icon="key" label="Passwords" onClick={open('passwords')} />
      <Item icon="lock" label="Vault" onClick={open('vault')} />
      <div className="menu-sep" />
      <div className="zoom-row">
        <span className="grow">Zoom</span>
        <button className="icon-btn sm" title="Zoom out" onClick={() => void api.invoke('window:zoom', 'out')}>
          <Icon name="minus" />
        </button>
        <button className="btn" style={{ height: 26, padding: '0 8px' }} onClick={() => void api.invoke('window:zoom', 'reset')}>
          Reset
        </button>
        <button className="icon-btn sm" title="Zoom in" onClick={() => void api.invoke('window:zoom', 'in')}>
          <Icon name="plus" />
        </button>
      </div>
      <Item icon="print" label="Print…" hint="Ctrl+P" onClick={run(() => api.invoke('window:print'))} />
      <Item icon="search" label="Find in page…" hint="Ctrl+F" onClick={run(onFind)} />
      <Item icon="code" label="Developer tools" hint="F12" onClick={run(() => api.invoke('window:devtools'))} />
      <div className="menu-sep" />
      <Item icon="gear" label="Settings" onClick={open('settings')} />
      {state.incognito && <div className="menu-title">Private window — nothing is saved</div>}
    </div>
  )
}

function ProfileMenu({ state, onClose }: { state: WindowState; onClose: () => void }): ReactElement {
  const data = useData(['profiles'], () => api.invoke('profiles:list'), { profiles: [], currentId: state.profileId })
  return (
    <div className="popup" style={{ width: 280 }}>
      <div className="menu-title">{state.incognito ? 'Private window' : 'Profiles'}</div>
      {!state.incognito &&
        data.profiles.map((p) => (
          <button
            key={p.id}
            className="menu-item"
            onClick={() => {
              onClose()
              if (p.id !== state.profileId) void api.invoke('profiles:open', p.id)
            }}
          >
            <span className="avatar" style={{ background: p.color, width: 22, height: 22, fontSize: 11 }}>
              {(p.name[0] ?? '?').toUpperCase()}
            </span>
            <span className="grow">{p.name}</span>
            {p.id === state.profileId && <Icon name="check" size={15} />}
          </button>
        ))}
      <div className="menu-sep" />
      <Item
        icon="incognito"
        label="Open private window"
        onClick={() => {
          onClose()
          void api.invoke('window:new', { incognito: true })
        }}
      />
      <Item
        icon="user"
        label="Manage profiles"
        onClick={() => {
          onClose()
          void api.invoke('tabs:new', 'browser://settings#profiles')
        }}
      />
    </div>
  )
}

function ShieldPopup({ state, tab, onClose }: { state: WindowState; tab?: TabInfo; onClose: () => void }): ReactElement {
  const status = useData<AdblockStatus | null>(['adblock'], () => api.invoke('adblock:status'), null)
  const internal = !tab || tab.security === 'internal'
  return (
    <div className="popup" style={{ width: 300 }}>
      <div className="popup-head">Ad &amp; tracker blocking</div>
      {!state.adblockGlobal ? (
        <div className="popup-stat">Ad blocking is turned off in settings.</div>
      ) : (
        <>
          <div className="popup-stat">
            <span>Blocked on this page</span>
            <b>{tab?.blocked ?? 0}</b>
          </div>
          <div className="popup-stat">
            <span>Blocked in total</span>
            <b>{(status?.totalBlocked ?? 0).toLocaleString()}</b>
          </div>
          <div className="popup-stat">
            <span>Filter lists</span>
            <b>{status?.loading ? 'Updating…' : status?.ready ? 'Ready' : status?.error ? 'Failed' : 'Loading…'}</b>
          </div>
          <div className="menu-sep" />
          <button
            className="menu-item"
            disabled={internal}
            onClick={() => {
              onClose()
              void api.invoke('site:toggleAdblock')
            }}
          >
            <span className="grow">Block ads on this site</span>
            <span className={`switch ${state.adblockEnabled ? 'on' : ''}`} />
          </button>
        </>
      )}
      <div className="menu-sep" />
      <Item
        icon="gear"
        label="Ad blocking settings"
        onClick={() => {
          onClose()
          void api.invoke('tabs:new', 'browser://settings#privacy')
        }}
      />
    </div>
  )
}
