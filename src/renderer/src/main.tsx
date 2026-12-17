import { StrictMode, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { Chrome } from './pages/Chrome'
import { Lock } from './pages/Lock'
import { NewTab } from './pages/NewTab'
import { Settings } from './pages/Settings'
import { Bookmarks } from './pages/Bookmarks'
import { History } from './pages/History'
import { Downloads } from './pages/Downloads'
import { Vault } from './pages/Vault'
import { Passwords } from './pages/Passwords'
import { ErrorPage } from './pages/ErrorPage'

function pick(page: string): ReactElement {
  switch (page) {
    case 'chrome':
      return <Chrome />
    case 'lock':
      return <Lock />
    case 'settings':
      return <Settings />
    case 'bookmarks':
      return <Bookmarks />
    case 'history':
      return <History />
    case 'downloads':
      return <Downloads />
    case 'vault':
      return <Vault />
    case 'passwords':
      return <Passwords />
    case 'error':
      return <ErrorPage />
    default:
      return <NewTab />
  }
}

const root = document.getElementById('root')!
if (!window.api) {
  root.textContent = 'This page is only available inside Photos.'
} else {
  createRoot(root).render(<StrictMode>{pick(window.api.page)}</StrictMode>)
}
