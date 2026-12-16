import fs from 'fs'
import path from 'path'

const stores = new Set<JsonStore<unknown>>()

/** Small JSON-file backed store with debounced, atomic writes. file=null keeps data in memory only. */
export class JsonStore<T> {
  data: T
  private timer: NodeJS.Timeout | null = null

  constructor(
    private file: string | null,
    defaults: T
  ) {
    this.data = defaults
    if (!file) return
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      this.data = Array.isArray(defaults) ? raw : { ...defaults, ...raw }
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
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(this.data))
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
