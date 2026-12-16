import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Strict CSP for the packaged UI (dev server needs inline scripts for hot reload).
const csp = {
  name: 'inject-csp',
  apply: 'build' as const,
  transformIndexHtml: (html: string): string =>
    html.replace(
      '<!--CSP-->',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: http: https:; connect-src \'none\'; object-src \'none\'" />'
    )
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    plugins: [react(), csp],
    base: './'
  }
})
