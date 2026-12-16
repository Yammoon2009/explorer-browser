import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { PinStatus } from '@shared/types'
import { Icon } from '../components/Icons'
import { api } from '../hooks'

const MAX = 8
const MIN = 4

type Step = 'unlock' | 'create' | 'confirm'

export function Lock(): ReactElement | null {
  const [status, setStatus] = useState<PinStatus | null>(null)
  const [step, setStep] = useState<Step>('unlock')
  const [pin, setPin] = useState('')
  const [first, setFirst] = useState('')
  const [msg, setMsg] = useState('')
  const [shake, setShake] = useState(false)
  const [lockedFor, setLockedFor] = useState(0)
  const [busy, setBusy] = useState(false)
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
      } else {
        if (value !== first) {
          setStep('create')
          setFirst('')
          return fail('PINs did not match. Try again.')
        }
        const r = await api.invoke('pin:set', value)
        if (!r.ok) fail(r.error ?? 'Could not set PIN')
      }
    } finally {
      setBusy(false)
    }
  }, [busy, first, lockedFor, step, fail])

  const press = useCallback(
    (d: string) => {
      if (lockedFor > 0) return
      setMsg('')
      setPin((p) => (p.length < MAX ? p + d : p))
    },
    [lockedFor]
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter') void submit()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [press, submit])

  if (!status) return null

  const title = step === 'unlock' ? 'Enter your PIN' : step === 'create' ? 'Create a PIN' : 'Confirm your PIN'
  const sub =
    step === 'unlock'
      ? 'Explorer is locked. Enter your PIN to continue.'
      : step === 'create'
        ? `Protect the browser with a ${MIN}–${MAX} digit PIN. It will be asked every time Explorer starts.`
        : 'Enter the same PIN again to confirm.'
  const slots = Math.max(MIN, pin.length)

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
      <h1>{title}</h1>
      <p>{sub}</p>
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
      {status.needsSetup && (
        <button className="link" onClick={() => void api.invoke('pin:skipSetup')}>
          Skip for now
        </button>
      )}
    </div>
  )
}
