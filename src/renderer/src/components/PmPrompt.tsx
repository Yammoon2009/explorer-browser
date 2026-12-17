import { useEffect, useState, type ReactElement } from 'react'
import type { PmAnswer, PmPrompt } from '@shared/types'
import { Icon } from './Icons'
import { api } from '../hooks'

export interface PmState {
  p: PmPrompt | null
  pin: string
  setPin: (v: string) => void
  pick: string
  setPick: (v: string) => void
  name: string
  setName: (v: string) => void
  err: string | null
  answer: (a: PmAnswer) => Promise<void>
  /** A passkey request: dims the page behind it. */
  isPasskey: boolean
  /** Any prompt card is showing, so the chrome view must cover the page to draw it. */
  open: boolean
}

/** Shared state for the password manager's questions ("Save password?", "Use a passkey?"). */
export function usePmPrompt(): PmState {
  const [p, setP] = useState<PmPrompt | null>(null)
  const [pin, setPin] = useState('')
  const [pick, setPick] = useState('')
  const [name, setName] = useState('')
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    const apply = (x: PmPrompt | null): void => {
      setP(x)
      setPin('')
      setErr(null)
      setName(x && x.kind === 'passkey-create' ? x.userName : '')
      setPick(x && x.kind === 'passkey-get' ? (x.accounts[0]?.id ?? '') : '')
    }
    void api.invoke('pm:prompt:current').then(apply)
    return api.on('pm:prompt', apply)
  }, [])

  const answer = async (a: PmAnswer): Promise<void> => {
    if (!p) return
    const r = await api.invoke('pm:prompt:respond', p.id, a)
    if (r.ok) return setP(null)
    setErr(r.error ?? 'Something went wrong')
    if (r.error === 'This request has expired') setP(null)
  }

  const isPasskey = !!p && (p.kind === 'passkey-create' || p.kind === 'passkey-get')
  return { p, pin, setPin, pick, setPick, name, setName, err, answer, isPasskey, open: !!p }
}

/** Save / update: a compact card floating at the top right. */
export function PmSaveCard({ pm }: { pm: PmState }): ReactElement | null {
  const { p, answer } = pm
  if (!p || (p.kind !== 'save' && p.kind !== 'update')) return null
  return (
    <div className="pm-card pm-compact" role="alertdialog" aria-label="Password manager">
      <div className="pm-card-head">
        <span className="pm-card-tile">
          <Icon name="key" size={16} />
        </span>
        <span className="pm-card-kind">{p.kind === 'save' ? 'Save password?' : 'Update password?'}</span>
        <button className="icon-btn pm-card-x" title="Not now" onClick={() => void answer({ action: 'dismiss' })}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="pm-card-row">
        <span className="pm-card-avatar">
          <Icon name="key" size={14} />
        </span>
        <span className="pm-card-who">
          <b>{p.host}</b>
          {p.username && <span className="sub">{p.username}</span>}
        </span>
      </div>
      <div className="pm-card-actions">
        <button className="pm-card-other" onClick={() => void answer({ action: 'never' })}>
          Never for this site
        </button>
        <span className="grow" />
        <button className="btn" onClick={() => void answer({ action: 'dismiss' })}>
          Not now
        </button>
        <button className="btn primary" onClick={() => void answer({ action: 'save' })}>
          {p.kind === 'save' ? 'Save' : 'Update'}
        </button>
      </div>
    </div>
  )
}

/** Passkey request: a compact card at the top right. Closing it hands the request to the system's own dialog. */
export function PmPasskeyCard({ pm }: { pm: PmState }): ReactElement | null {
  const { p, pin, setPin, pick, setPick, name, setName, err, answer } = pm
  useEffect(() => {
    if (!pm.isPasskey) return
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void answer({ action: 'deny' })
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [pm.isPasskey, answer])

  if (!p || (p.kind !== 'passkey-create' && p.kind !== 'passkey-get')) return null
  const create = p.kind === 'passkey-create'
  const needsPin = p.needsPin
  const canGo = !needsPin || pin.length >= 4
  const go = (id = pick): void => void answer({ action: 'allow', accountId: id, accountName: name, pin })
  const system = (): void => void answer({ action: 'other' })

  return (
    <>
      <div className="pm-dim" />
      <div className="pm-card pm-compact" role="alertdialog" aria-label="Passkey">
        <div className="pm-card-head">
          <span className="pm-card-tile">
            <Icon name="key" size={16} />
          </span>
          <span className="pm-card-kind">{create ? 'Create a passkey' : 'Passkey sign-in'}</span>
          <button className="icon-btn pm-card-x" title="Use another device or security key" onClick={system}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="pm-card-sub">
          {create ? (
            <>
              for <b>{p.rpName}</b>
            </>
          ) : (
            <>
              Choose a saved passkey to sign in to <b>{p.host}</b>
            </>
          )}
        </div>

        {create && (
          <>
            <input className="field pm-card-pin" list="pm-accts" placeholder="Account (username or email)" value={name} onChange={(e) => setName(e.target.value)} />
            <datalist id="pm-accts">
              {p.suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </>
        )}

        {!create && (
          <div className="pm-card-list">
            {p.accounts.map((a) => (
              <button
                key={a.id}
                className={'pm-card-acct' + (pick === a.id ? ' on' : '')}
                onClick={() => {
                  setPick(a.id)
                  if (!needsPin) go(a.id)
                }}
              >
                <span className="pm-card-avatar">
                  <Icon name="key" size={14} />
                </span>
                <span className="pm-card-who">
                  <b>{a.displayName || a.userName}</b>
                  {a.displayName && a.userName && a.displayName !== a.userName && <span className="sub">{a.userName}</span>}
                </span>
              </button>
            ))}
          </div>
        )}

        {needsPin && (
          <input
            className="field pm-card-pin"
            type="password"
            inputMode="numeric"
            maxLength={8}
            placeholder="Enter your PIN"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && canGo && go()}
          />
        )}
        {err && <div className="pm-err">{err}</div>}
        {(create || needsPin) && (
          <div className="pm-card-actions">
            <span className="grow" />
            <button className="btn primary" disabled={!canGo} onClick={() => go()}>
              {create ? 'Create passkey' : 'Continue'}
            </button>
          </div>
        )}
        <div className="pm-card-foot">Close this to use a security key or another device.</div>
      </div>
    </>
  )
}
