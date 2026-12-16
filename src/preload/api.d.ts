import type { BrowserApi } from '../shared/api'
declare global {
  interface Window {
    api: BrowserApi
  }
}
export {}
