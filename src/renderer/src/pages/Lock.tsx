import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PinStatus } from '@shared/types'
import { Icon } from '../components/Icons'
import { RecoveryCodeView } from '../components/Recovery'
import { api } from '../hooks'

const MAX = 8
const MIN = 4

type Step = 'unlock' | 'create' | 'confirm' | 'recover' | 'code'

export function Lock(): ReactElement | null {
  const [status, setStatus] = useState<PinStatus | null>(null)
  const [step, setStep] = useState<Step>('unlock')
  const [pin, setPin] = useState('')
  const [first, setFirst] = useState('')
  const [msg, setMsg] = useState('')
  const [shake, setShake] = useState(false)
  const [lockedFor, setLockedFor] = useState(0)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [rec, setRec] = useState({ code: '', pin: '', again: '' })
  const pinRef = useRef(pin)
  pinRef.current = pin

  useEffect(() => {
    document.title = 'Explorer'
    void api.invoke('pin:status').then((s) => {
      setStatus(s)
      setStep(s.needsSetup ? 'create' : 'unlock')
    })
  }, [])

  useEffect(() => {
    if (lockedFor <= 0) return
    const t = setTimeout(() => {
      setLockedFor((n) => n - 1)
      if (lockedFor <= 1) setMsg('')
    }, 1000)
    return () => clearTimeout(t)
  }, [lockedFor])

  const fail = useCallback((text: string) => {
    setMsg(text)
    setShake(true)
    setPin('')
    setTimeout(() => setShake(false), 400)
  }, [])

  const showCode = useCallback((c: string | undefined) => {
    if (c) {
      setCode(c)
      setStep('code')
    } else {
      void api.invoke('pin:continue')
    }
  }, [])

  const submit = useCallback(async () => {
    const value = pinRef.current
    if (busy || lockedFor > 0) return
    if (value.length < MIN) return fail(`Enter at least ${MIN} digits`)
    setBusy(true)
    try {
      if (step === 'unlock') {
        const r = await api.invoke('pin:verify', value)
        if (!r.ok) {
          if (r.locked) setLockedFor(r.locked)
          fail(r.locked ? `Too many attempts. Try again in ${r.locked}s` : (r.error ?? 'Incorrect PIN'))
        }
      } else if (step === 'create') {
        setFirst(value)
        setPin('')
        setMsg('')
        setStep('confirm')
      } else if (step === 'confirm') {
        if (value !== first) {
          setStep('create')
          setFirst('')
          return fail('PINs did not match. Try again.')
        }
        const r = await api.invoke('pin:set', value)
        if (!r.ok) fail(r.error ?? 'Could not set PIN')
        else showCode(r.recoveryCode)
      }
    } finally {
      setBusy(false)
    }
  }, [busy, first, lockedFor, step, fail, showCode])

  const submitRecovery = async (): Promise<void> => {
    if (busy) return
    if (!/^\d{4,8}$/.test(rec.pin)) return setMsg('The new PIN must be 4 to 8 digits')
    if (rec.pin !== rec.again) return setMsg('The new PINs do not match')
    setBusy(true)
    try {
      const r = await api.invoke('pin:recover', rec.code, rec.pin)
      if (!r.ok) {
        if (r.locked) setLockedFor(r.locked)
        return setMsg(r.error ?? 'That recovery code is not correct')
      }
      setMsg('')
      showCode(r.recoveryCode)
    } finally {
      setBusy(false)
    }
  }

  const press = useCallback(
    (d: string) => {
      if (lockedFor > 0) return
      setMsg('')
      setPin((p) => (p.length < MAX ? p + d : p))
    },
    [lockedFor]
  )

  const keypadStep = step === 'unlock' || step === 'create' || step === 'confirm'
  useEffect(() => {
    if (!keypadStep) return
    const onKey = (e: KeyboardEvent): void => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter') void submit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press, submit, keypadStep])

  if (!status) return null

  const titles: Record<Step, string> = {
    unlock: 'Enter your PIN',
    create: 'Create a PIN',
    confirm: 'Confirm your PIN',
    recover: 'Reset your PIN',
    code: 'Save your recovery code'
  }
  const subs: Record<Step, string> = {
    unlock: 'Explorer is locked. Enter your PIN to continue.',
    create: `Protect Explorer with a ${MIN}–${MAX} digit PIN. It will be asked every time Explorer starts.`,
    confirm: 'Enter the same PIN again to confirm.',
    recover: 'Enter your recovery code and choose a new PIN.',
    code: 'You will need this if you ever forget your PIN.'
  }
  const slots = Math.max(MIN, pin.length)
  const digitsOnly = (v: string): string => v.replace(/\D/g, '').slice(0, MAX)

  return (
    <div className="lock">
      <div className="titlebar">
        <button className="close" title="Quit" onClick={() => void api.invoke('pin:quit')}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="emblem">
        <Icon name={step === 'unlock' ? 'lock' : 'shieldCheck'} size={30} />
      </div>
      <h1>{titles[step]}</h1>
      <p>{subs[step]}</p>

      {keypadStep && (
        <>
          <div className={`pin-dots ${shake ? 'shake' : ''}`}>
            {Array.from({ length: slots }, (_, i) => (
              <i key={i} className={i < pin.length ? 'on' : ''} />
            ))}
          </div>
          <div className="msg">{lockedFor > 0 ? `Too many attempts. Try again in ${lockedFor}s` : msg}</div>
          <div className="keypad">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <button key={d} disabled={lockedFor > 0} onClick={() => press(d)}>
                {d}
              </button>
            ))}
            <button className="ghost" onClick={() => setPin((p) => p.slice(0, -1))} title="Delete">
              ⌫
            </button>
            <button disabled={lockedFor > 0} onClick={() => press('0')}>
              0
            </button>
            <button className="ghost" style={{ color: 'var(--accent)', fontWeight: 600 }} disabled={busy || lockedFor > 0} onClick={() => void submit()} title="Enter">
              {step === 'create' ? 'Next' : 'OK'}
            </button>
          </div>
          {step === 'unlock' && status.hasRecovery && (
            <button
              className="link"
              onClick={() => {
                setPin('')
                setMsg('')
                setStep('recover')
              }}
            >
              Forgot PIN?
            </button>
          )}
          {status.needsSetup && step !== 'unlock' && (
            <button className="link" onClick={() => void api.invoke('pin:skipSetup')}>
              Skip for now
            </button>
          )}
        </>
      )}

      {step === 'recover' && (
        <form
          style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}
          onSubmit={(e) => {
            e.preventDefault()
            void submitRecovery()
          }}
        >
          <input
            className="field"
            style={{ width: '100%', userSelect: 'text', textTransform: 'uppercase', letterSpacing: '0.05em' }}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autoFocus
            spellCheck={false}
            value={rec.code}
            onChange={(e) => setRec({ ...rec, code: e.target.value })}
          />
          <input className="field" style={{ width: '100%' }} type="password" inputMode="numeric" placeholder="New PIN (4–8 digits)" value={rec.pin} onChange={(e) => setRec({ ...rec, pin: digitsOnly(e.target.value) })} />
          <input className="field" style={{ width: '100%' }} type="password" inputMode="numeric" placeholder="Repeat new PIN" value={rec.again} onChange={(e) => setRec({ ...rec, again: digitsOnly(e.target.value) })} />
          <div className="msg">{lockedFor > 0 ? `Too many attempts. Try again in ${lockedFor}s` : msg}</div>
          <button className="btn primary" type="submit" disabled={busy || lockedFor > 0 || !rec.code.trim()} style={{ justifyContent: 'center' }}>
            Reset PIN
          </button>
          <button
            className="link"
            type="button"
            style={{ marginTop: 0 }}
            onClick={() => {
              setMsg('')
              setStep('unlock')
            }}
          >
            Back
          </button>
        </form>
      )}

      {step === 'code' && <RecoveryCodeView code={code} onDone={() => void api.invoke('pin:continue')} doneLabel="Open Explorer" />}
    </div>
  )
}
