import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

const stores = new Set<JsonStore<unknown>>()

const MAGIC = Buffer.from('EXJ1')
let dataKey: Buffer | null = null

/**
 * Sets (or clears) the key used for stores created with `secret: true`, and rewrites those stores so the
 * files on disk match: encrypted with a key, plain JSON without one.
 */
export function setDataKey(key: Buffer | null): void {
  dataKey = key
  for (const s of stores) if (s.secret) s.flush()
}

function seal(json: string, file: string): Buffer {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', dataKey!, iv)
  c.setAAD(Buffer.from(path.basename(file)))
  const ct = Buffer.concat([c.update(json, 'utf8'), c.final()])
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct])
}

function unseal(raw: Buffer, file: string): string | null {
  if (!dataKey) return null
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', dataKey, raw.subarray(4, 16))
    d.setAAD(Buffer.from(path.basename(file)))
    d.setAuthTag(raw.subarray(16, 32))
    return Buffer.concat([d.update(raw.subarray(32)), d.final()]).toString('utf8')
  } catch {
    return null
  }
}

/** Small JSON-file backed store with debounced, atomic writes. file=null keeps data in memory only. */
export class JsonStore<T> {
  data: T
  private timer: NodeJS.Timeout | null = null
  /** an encrypted file we could not open: never write over it */
  private blocked = false

  constructor(
    private file: string | null,
    defaults: T,
    /** encrypt at rest whenever a data key is set (PIN lock on) */
    readonly secret = false
  ) {
    this.data = defaults
    if (!file) return
    try {
      const buf = fs.readFileSync(file)
      let text: string | null
      if (buf.length > 32 && buf.subarray(0, 4).equals(MAGIC)) {
        text = unseal(buf, file)
        if (text === null) {
          // wrong or missing key (e.g. recovered without a backed-up key): keep the file aside, start empty
          try {
            fs.renameSync(file, `${file}.unreadable-${Date.now()}`)
          } catch {
            this.blocked = true
          }
        }
      } else text = buf.toString('utf8')
      if (text !== null) {
        const raw = JSON.parse(text)
        this.data = Array.isArray(defaults) ? raw : { ...defaults, ...raw }
      }
    } catch {
      /* first run or corrupt file: use defaults */
    }
    stores.add(this as JsonStore<unknown>)
  }

  save(): void {
    if (!this.file) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  }

  flush(): void {
    if (!this.file) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.blocked) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      const json = JSON.stringify(this.data)
      fs.writeFileSync(tmp, this.secret && dataKey ? seal(json, this.file) : json)
      fs.renameSync(tmp, this.file)
    } catch (err) {
      console.error('Failed to write', this.file, err)
    }
  }

  dispose(): void {
    this.flush()
    stores.delete(this as JsonStore<unknown>)
  }
}

export function flushAllStores(): void {
  for (const s of stores) s.flush()
}
