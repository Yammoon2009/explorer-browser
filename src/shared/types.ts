export type ThemeMode = 'system' | 'light' | 'dark'
export type StartupMode = 'newtab' | 'homepage' | 'restore'

export interface SearchEngine {
  id: string
  name: string
  /** `%s` is replaced with the URL-encoded query */
  url: string
}

export const SEARCH_ENGINES: SearchEngine[] = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  { id: 'brave', name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  { id: 'ecosia', name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' }
]

export interface FilterListDef {
  id: string
  name: string
  description: string
  url: string
}

export const FILTER_LISTS: FilterListDef[] = [
  {
    id: 'easylist',
    name: 'EasyList',
    description: 'Primary ad-blocking list',
    url: 'https://easylist.to/easylist/easylist.txt'
  },
  {
    id: 'easyprivacy',
    name: 'EasyPrivacy',
    description: 'Blocks trackers and analytics',
    url: 'https://easylist.to/easylist/easyprivacy.txt'
  },
  {
    id: 'adguard-base',
    name: 'AdGuard Base',
    description: 'AdGuard general ad filter',
    url: 'https://filters.adtidy.org/extension/ublock/filters/2.txt'
  },
  {
    id: 'adguard-tracking',
    name: 'AdGuard Tracking Protection',
    description: 'AdGuard tracker filter',
    url: 'https://filters.adtidy.org/extension/ublock/filters/3.txt'
  },
  {
    id: 'adguard-annoyances',
    name: 'AdGuard Annoyances',
    description: 'Cookie notices, pop-ups and widgets',
    url: 'https://filters.adtidy.org/extension/ublock/filters/14.txt'
  }
]

export interface Settings {
  theme: ThemeMode
  homepage: string
  searchEngine: string
  startup: StartupMode
  showBookmarksBar: boolean
  askDownloadLocation: boolean
  /** download updates in the background and install them on the next restart (opt-in) */
  autoUpdate: boolean
  downloadPath: string
  sendDoNotTrack: boolean
  adblockEnabled: boolean
  adblockLists: Record<string, boolean>
  /** hostnames where ad blocking is switched off */
  adblockAllowlist: string[]
  /** password manager: offer to save logins after signing in */
  passwordsOffer: boolean
  /** password manager: suggest saved logins on login forms */
  passwordsAutofill: boolean
  /** act as a passkey provider for sites that ask for one */
  passkeysEnabled: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  homepage: 'browser://newtab',
  searchEngine: 'google',
  startup: 'newtab',
  showBookmarksBar: true,
  askDownloadLocation: false,
  autoUpdate: false,
  downloadPath: '',
  sendDoNotTrack: true,
  adblockEnabled: true,
  adblockLists: {
    easylist: true,
    easyprivacy: true,
    'adguard-base': true,
    'adguard-tracking': true,
    'adguard-annoyances': false
  },
  adblockAllowlist: [],
  passwordsOffer: true,
  passwordsAutofill: true,
  passkeysEnabled: true
}

export interface Profile {
  id: string
  name: string
  color: string
}

export type SecurityState = 'secure' | 'insecure' | 'internal' | 'none'

export interface TabInfo {
  id: number
  title: string
  /** URL shown in the address bar (internal pages are shown as browser://...) */
  url: string
  favicon?: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  pinned: boolean
  audible: boolean
  muted: boolean
  blocked: number
  security: SecurityState
}

export interface WindowState {
  tabs: TabInfo[]
  activeId: number | null
  profileId: string
  profileName: string
  profileColor: string
  incognito: boolean
  fullscreen: boolean
  bookmarked: boolean
  /** ad blocking is active for the current site */
  adblockEnabled: boolean
  adblockGlobal: boolean
}

export interface Bookmark {
  id: string
  type: 'bookmark' | 'folder'
  title: string
  url?: string
  parentId: string | null
  createdAt: number
}

export interface HistoryEntry {
  id: string
  url: string
  title: string
  visitedAt: number
}

export type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadEntry {
  id: string
  url: string
  filename: string
  savePath: string
  totalBytes: number
  receivedBytes: number
  state: DownloadState
  startedAt: number
}

export interface Suggestion {
  kind: 'search' | 'bookmark' | 'history' | 'url'
  text: string
  title?: string
  url?: string
}

export interface PinStatus {
  enabled: boolean
  /** true until the user has either set a PIN or skipped the first-run setup */
  needsSetup: boolean
  /** a recovery code exists for the current PIN */
  hasRecovery: boolean
}

export interface AdblockStatus {
  enabled: boolean
  ready: boolean
  loading: boolean
  totalBlocked: number
  lastUpdated: number | null
  error: string | null
}

export interface VaultItem {
  id: string
  name: string
  size: number
  addedAt: number
}

export interface VaultStatus {
  /** a vault has been created */
  exists: boolean
  /** the PIN was entered recently enough to open it */
  unlocked: boolean
  count: number
  bytes: number
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported'
  currentVersion: string
  /** the newer version, when there is one */
  version?: string
  percent?: number
  error?: string
  /** why updating from inside the app is not possible */
  reason?: 'dev' | 'portable'
  releasesUrl: string
}

export type DataKind = 'updater' | 'bookmarks' | 'history' | 'downloads' | 'settings' | 'profiles' | 'adblock' | 'vault' | 'passwords'

export interface FindResult {
  matches: number
  active: number
}

// ── password manager ──
export type { LoginSummary, PasskeySummary } from '../core/passwords/types'
import type { LoginSummary, PasskeySummary } from '../core/passwords/types'

export interface PasswordsStatus {
  /** the PIN lock is on, so the manager has a key to encrypt with */
  available: boolean
  /** the PIN was entered recently enough to view, copy or export secrets */
  unlocked: boolean
  /** private windows never use the manager */
  incognito: boolean
}

export interface PasswordsList {
  logins: LoginSummary[]
  passkeys: PasskeySummary[]
  neverSave: string[]
}

/** A question from the password manager, shown in the browser chrome. */
export type PmPrompt =
  | { id: string; kind: 'save' | 'update'; host: string; username: string }
  | { id: string; kind: 'passkey-create'; host: string; rpName: string; userName: string; suggestions: string[]; needsPin: boolean }
  | { id: string; kind: 'passkey-get'; host: string; accounts: { id: string; userName: string; displayName: string }[]; needsPin: boolean }

export interface PmAnswer {
  action: 'save' | 'never' | 'dismiss' | 'allow' | 'deny' | 'other'
  /** passkey prompts: which account to sign in with */
  accountId?: string
  /** passkey creation: the account name to link the passkey with */
  accountName?: string
  /** passkey prompts when the PIN window has expired */
  pin?: string
}
