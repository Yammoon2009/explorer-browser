import { useEffect, useRef, useState } from 'react'
import type { DataKind } from '@shared/types'

export const api = window.api

/** Loads data via `load` and reloads it whenever main reports a change of one of `kinds`. */
export function useData<T>(kinds: DataKind[], load: () => Promise<T>, initial: T): T {
  const [value, setValue] = useState<T>(initial)
  const loader = useRef(load)
  loader.current = load
  const key = kinds.join(',')
  useEffect(() => {
    let alive = true
    const run = (): void => {
      loader.current().then(
        (v) => alive && setValue(v),
        () => undefined
      )
    }
    run()
    const off = api.on('data-changed', (k) => {
      if (kinds.includes(k)) run()
    })
    return () => {
      alive = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return value
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

const TILE_COLORS = ['#4f8cff', '#e5534b', '#2ea043', '#c78a14', '#a371f7', '#db61a2', '#1b9aaa', '#e0702b']
export function tileColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return TILE_COLORS[h % TILE_COLORS.length]
}

export function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1)
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export function useToast(): [string | null, (m: string) => void] {
  const [msg, setMsg] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  return [
    msg,
    (m: string) => {
      setMsg(m)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setMsg(null), 2600)
    }
  ]
}
