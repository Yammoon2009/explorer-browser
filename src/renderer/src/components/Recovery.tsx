import { useState, type ReactElement } from 'react'

/** Shows a freshly created recovery code and makes the user confirm they stored it. */
export function RecoveryCodeView({ code, onDone, doneLabel = 'Continue' }: { code: string; onDone: () => void; doneLabel?: string }): ReactElement {
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ width: '100%' }}>
      <div
        style={{
          fontFamily: 'Consolas, "Cascadia Mono", monospace',
          fontSize: 20,
          letterSpacing: '0.06em',
          textAlign: 'center',
          padding: '14px 8px',
          borderRadius: 10,
          border: '1px dashed var(--border)',
          background: 'var(--surface)',
          userSelect: 'text',
          margin: '4px 0 10px'
        }}
      >
        {code}
      </div>
      <p style={{ color: 'var(--text-dim)', lineHeight: 1.45, margin: '0 0 12px', fontSize: 12.5 }}>
        If you forget your PIN, this code is the only way to reset it from the lock screen. It is shown once and can’t be looked up later. Store it somewhere safe.
      </p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void navigator.clipboard.writeText(code).then(() => setCopied(true))
          }}
        >
          {copied ? 'Copied' : 'Copy code'}
        </button>
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I saved my recovery code
      </label>
      <button type="button" className="btn primary" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </button>
    </div>
  )
}
