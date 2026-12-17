import type {
  AdblockStatus,
  Bookmark,
  DataKind,
  DownloadEntry,
  FindResult,
  HistoryEntry,
  PasswordsList,
  PasswordsStatus,
  PinStatus,
  PmAnswer,
  PmPrompt,
  Profile,
  Settings,
  Suggestion,
  UpdateStatus,
  VaultItem,
  VaultStatus,
  WindowState
} from './types'

/** Request/response calls (renderer -> main). */
export interface InvokeApi {
  // window chrome
  'state:get': () => Promise<WindowState>
  'chrome:setExpanded': (expanded: boolean) => Promise<void>
  'chrome:setHeight': (height: number) => Promise<void>
  'tabs:new': (url?: string) => Promise<void>
  'tabs:close': (id: number) => Promise<void>
  'tabs:activate': (id: number) => Promise<void>
  'tabs:move': (id: number, index: number) => Promise<void>
  'tabs:contextMenu': (id: number) => Promise<void>
  'nav:go': (input: string, newTab?: boolean) => Promise<void>
  'nav:back': () => Promise<void>
  'nav:forward': () => Promise<void>
  'nav:reload': (hard?: boolean) => Promise<void>
  'nav:stop': () => Promise<void>
  'nav:home': () => Promise<void>
  'find:start': (text: string, forward: boolean, matchCase: boolean) => Promise<void>
  'find:stop': () => Promise<void>
  'window:new': (opts?: { profileId?: string; incognito?: boolean }) => Promise<void>
  'window:devtools': () => Promise<void>
  'window:print': () => Promise<void>
  'window:zoom': (dir: 'in' | 'out' | 'reset') => Promise<void>
  'suggest': (query: string) => Promise<Suggestion[]>
  'site:toggleAdblock': () => Promise<void>

  // bookmarks
  'bookmarks:list': () => Promise<Bookmark[]>
  'bookmarks:toggleCurrent': () => Promise<void>
  'bookmarks:add': (b: { title: string; url?: string; type?: 'bookmark' | 'folder'; parentId?: string | null }) => Promise<Bookmark>
  'bookmarks:update': (id: string, patch: Partial<Pick<Bookmark, 'title' | 'url' | 'parentId'>>) => Promise<void>
  'bookmarks:remove': (id: string) => Promise<void>

  // history
  'history:list': (query?: string) => Promise<HistoryEntry[]>
  'history:remove': (id: string) => Promise<void>
  'history:clear': () => Promise<void>

  // downloads
  'downloads:list': () => Promise<DownloadEntry[]>
  'downloads:pause': (id: string) => Promise<void>
  'downloads:resume': (id: string) => Promise<void>
  'downloads:cancel': (id: string) => Promise<void>
  'downloads:open': (id: string) => Promise<void>
  'downloads:show': (id: string) => Promise<void>
  'downloads:remove': (id: string) => Promise<void>
  'downloads:clear': () => Promise<void>

  // settings / profiles
  'settings:get': () => Promise<Settings>
  'settings:set': (patch: Partial<Settings>) => Promise<Settings>
  'profiles:list': () => Promise<{ profiles: Profile[]; currentId: string }>
  'profiles:create': (name: string, color: string) => Promise<Profile>
  'profiles:update': (id: string, patch: Partial<Pick<Profile, 'name' | 'color'>>) => Promise<void>
  'profiles:delete': (id: string) => Promise<void>
  'profiles:open': (id: string) => Promise<void>
  'data:clear': (opts: { history: boolean; cache: boolean; cookies: boolean; downloads: boolean }) => Promise<void>

  // ad blocking
  'adblock:status': () => Promise<AdblockStatus>
  'adblock:refresh': () => Promise<void>

  // updates
  'updater:status': () => Promise<UpdateStatus>
  'updater:check': () => Promise<void>
  'updater:download': () => Promise<void>
  'updater:install': () => Promise<void>

  // download vault
  'vault:status': () => Promise<VaultStatus>
  'vault:create': (pin: string) => Promise<{ ok: boolean; error?: string; recoveryCode?: string }>
  'vault:unlock': (pin: string) => Promise<{ ok: boolean; error?: string; locked?: number }>
  'vault:lock': () => Promise<void>
  'vault:list': () => Promise<VaultItem[]>
  'vault:addFiles': (deleteOriginals: boolean) => Promise<{ added: number; failed: string[] }>
  'vault:addDownload': (downloadId: string) => Promise<{ ok: boolean; error?: string }>
  'vault:open': (id: string) => Promise<void>
  'vault:export': (id: string) => Promise<boolean>
  'vault:remove': (id: string) => Promise<void>
  'vault:destroy': (pin: string) => Promise<{ ok: boolean; error?: string }>

  // password manager
  'pm:status': () => Promise<PasswordsStatus>
  'pm:unlock': (pin: string) => Promise<{ ok: boolean; error?: string; locked?: number }>
  'pm:lock': () => Promise<void>
  'pm:list': () => Promise<PasswordsList>
  'pm:reveal': (id: string) => Promise<string>
  'pm:copy': (id: string) => Promise<void>
  'pm:copyUsername': (id: string) => Promise<void>
  'pm:add': (input: { url: string; username: string; password: string; name?: string; note?: string }) => Promise<void>
  'pm:update': (id: string, patch: { url?: string; username?: string; password?: string; name?: string; note?: string }) => Promise<void>
  'pm:remove': (id: string) => Promise<void>
  'pm:generate': (opts?: { length?: number; symbols?: boolean; readable?: boolean }) => Promise<string>
  'pm:import': () => Promise<{ added: number; skipped: number } | null>
  'pm:export': () => Promise<boolean>
  'pm:neverSave:remove': (site: string) => Promise<void>
  'pm:passkey:remove': (id: string) => Promise<void>
  'pm:audit': () => Promise<Record<string, ('weak' | 'reused')[]>>
  'pm:prompt:current': () => Promise<PmPrompt | null>
  'pm:prompt:respond': (id: string, answer: PmAnswer) => Promise<{ ok: boolean; error?: string; locked?: number }>

  // PIN
  'pin:status': () => Promise<PinStatus>
  'pin:set': (newPin: string, currentPin?: string) => Promise<{ ok: boolean; error?: string; recoveryCode?: string }>
  'pin:disable': (currentPin: string) => Promise<{ ok: boolean; error?: string }>
  'pin:verify': (pin: string) => Promise<{ ok: boolean; locked?: number; error?: string }>
  'pin:recover': (code: string, newPin: string) => Promise<{ ok: boolean; error?: string; locked?: number; recoveryCode?: string }>
  'pin:newRecovery': (currentPin: string) => Promise<{ ok: boolean; error?: string; recoveryCode?: string }>
  /** lock screen: proceed to the browser after a PIN was created/recovered and its recovery code was shown */
  'pin:continue': () => Promise<void>
  'pin:skipSetup': () => Promise<void>
  'pin:quit': () => Promise<void>
}

/** Events (main -> renderer). */
export interface EventApi {
  'state': (state: WindowState) => void
  'data-changed': (kind: DataKind) => void
  'find-result': (r: FindResult) => void
  'focus-address': () => void
  'open-find': () => void
  'pm:prompt': (p: PmPrompt | null) => void
}

export interface BrowserApi {
  invoke<K extends keyof InvokeApi>(channel: K, ...args: Parameters<InvokeApi[K]>): ReturnType<InvokeApi[K]>
  on<K extends keyof EventApi>(channel: K, cb: EventApi[K]): () => void
  platform: string
  /** Page name this renderer was loaded as (chrome, settings, lock ...) */
  page: string
}

export type { DataKind }
