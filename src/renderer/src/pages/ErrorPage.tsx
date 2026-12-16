import { useEffect, type ReactElement } from 'react'
import { Icon } from '../components/Icons'

function describe(code: number): { title: string; hint: string } {
  if (code === -105 || code === -137) return { title: "This site can't be reached", hint: "The server's address could not be found. Check for typos in the address." }
  if (code === -106) return { title: "You're offline", hint: 'Check your internet connection and try again.' }
  if (code === -102) return { title: 'Connection refused', hint: 'The site refused the connection. It may be down.' }
  if (code === -118 || code === -7) return { title: 'Connection timed out', hint: 'The site took too long to respond.' }
  if (code === -101 || code === -100) return { title: 'Connection reset', hint: 'The connection was interrupted. Try reloading.' }
  if (code <= -200 && code > -300) return { title: 'Your connection is not private', hint: "The site's security certificate could not be verified, so the page was not loaded." }
  if (code === -1) return { title: 'This page crashed', hint: 'Reload the page to try again.' }
  return { title: "This page can't be loaded", hint: 'Something went wrong while loading the page.' }
}

export function ErrorPage(): ReactElement {
  const p = new URLSearchParams(location.search)
  const url = p.get('url') ?? ''
  const code = Number(p.get('code') ?? 0)
  const desc = p.get('desc') ?? ''
  const { title, hint } = describe(code)
  useEffect(() => {
    document.title = title
  }, [title])
  return (
    <div className="err page">
      <div className="box">
        <div style={{ color: 'var(--text-dim)' }}>
          <Icon name="warn" size={44} />
        </div>
        <h1>{title}</h1>
        <p style={{ color: 'var(--text-dim)', lineHeight: 1.5, userSelect: 'text' }}>
          {url && <b style={{ color: 'var(--text)' }}>{url}</b>}
          <br />
          {hint}
        </p>
        {url && (
          <button className="btn primary" onClick={() => (location.href = url)}>
            <Icon name="reload" /> Try again
          </button>
        )}
        <div className="code">{desc || 'Error'} {code ? `(${code})` : ''}</div>
      </div>
    </div>
  )
}
