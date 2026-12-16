import type { ReactElement } from 'react'
import { hostOf, tileColor } from '../hooks'

/** Letter tile used wherever we have no favicon (and don't want to leak hosts to a favicon service). */
export function Tile({ url, title, size }: { url?: string; title?: string; size?: number }): ReactElement {
  const host = url ? hostOf(url) : ''
  const label = (host || title || '?').replace(/^[^a-z0-9]+/i, '')[0]?.toUpperCase() ?? '?'
  return (
    <div className="tile" style={{ background: tileColor(host || title || ''), width: size, height: size, fontSize: size ? size * 0.42 : undefined }}>
      {label}
    </div>
  )
}
