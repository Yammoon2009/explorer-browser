import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'

export const SWATCHES = ['#4f8cff', '#e5534b', '#2ea043', '#d29922', '#a371f7', '#db61a2', '#39c5cf', '#f0883e']

export function Modal({
  title,
  children,
  onClose,
  onSubmit,
  submitLabel = 'Save',
  danger,
  error,
  busy
}: {
  title: string
  children: ReactNode
  onClose: () => void
  onSubmit: () => void
  submitLabel?: string
  danger?: boolean
  error?: string | null
  busy?: boolean
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector<HTMLInputElement>('input,select')?.focus()
  }, [])
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        ref={ref as never}
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <h2>{title}</h2>
        {children}
        <div className="err-text">{error}</div>
        <div className="buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  )
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }): ReactElement {
  return (
    <div className="swatches">
      {SWATCHES.map((c) => (
        <button key={c} type="button" className={c === value ? 'sel' : ''} style={{ background: c }} onClick={() => onChange(c)} aria-label={c} />
      ))}
    </div>
  )
}

export function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }): ReactElement {
  return <button type="button" role="switch" aria-checked={on} className={`switch ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />
}

export function useDraft<T>(initial: T): [T, (patch: Partial<T>) => void] {
  const [v, setV] = useState<T>(initial)
  return [v, (patch) => setV((p) => ({ ...p, ...patch }))]
}
