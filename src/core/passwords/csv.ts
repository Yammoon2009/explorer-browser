/** Chrome/Edge/Firefox-compatible CSV: name,url,username,password,note */

export interface CsvLogin {
  name: string
  url: string
  username: string
  password: string
  note: string
}

const HEADER = ['name', 'url', 'username', 'password', 'note']

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((x) => x !== '')) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x !== '')) rows.push(row)
  return rows
}

/** Reads a browser password export. Column order comes from the header row, so Chrome, Edge and Firefox all work. */
export function readLoginsCsv(text: string): CsvLogin[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const head = rows[0].map((h) => h.trim().toLowerCase())
  const col = (...names: string[]): number => head.findIndex((h) => names.includes(h))
  const iName = col('name', 'title')
  const iUrl = col('url', 'login_uri', 'origin', 'website')
  const iUser = col('username', 'login_username', 'user')
  const iPass = col('password', 'login_password')
  const iNote = col('note', 'notes')
  if (iUrl < 0 || iPass < 0) return []
  const out: CsvLogin[] = []
  for (const r of rows.slice(1)) {
    const password = r[iPass] ?? ''
    if (!password) continue
    out.push({ name: iName >= 0 ? (r[iName] ?? '') : '', url: r[iUrl] ?? '', username: iUser >= 0 ? (r[iUser] ?? '') : '', password, note: iNote >= 0 ? (r[iNote] ?? '') : '' })
  }
  return out
}

const quote = (s: string): string => (/[",\r\n]/.test(s) || /^[=+\-@\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)

export function writeLoginsCsv(rows: CsvLogin[]): string {
  return [HEADER.join(','), ...rows.map((r) => [r.name, r.url, r.username, r.password, r.note].map(quote).join(','))].join('\r\n') + '\r\n'
}
