// Renders the app icon: `npx electron scripts/make-icon.cjs`
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<defs>
<linearGradient id="back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2b632"/><stop offset="1" stop-color="#dc9a12"/></linearGradient>
<linearGradient id="front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd966"/><stop offset="1" stop-color="#f5b82e"/></linearGradient>
</defs>
<path d="M24 68a14 14 0 0 1 14-14h60l22 24h98a14 14 0 0 1 14 14v100a14 14 0 0 1-14 14H38a14 14 0 0 1-14-14z" fill="url(#back)"/>
<rect x="24" y="96" width="208" height="110" rx="14" fill="url(#front)"/>
<rect x="24" y="96" width="208" height="6" fill="#fff" opacity=".35"/></svg>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:transparent">${svg}</body>`))
  await new Promise((r) => setTimeout(r, 400))
  const png = (await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 })).toPNG()
  fs.mkdirSync('resources', { recursive: true })
  fs.mkdirSync('build', { recursive: true })
  fs.writeFileSync('resources/icon.png', png)
  // ICO container holding one 256x256 PNG image
  const head = Buffer.alloc(22)
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4)
  head[6] = 0; head[7] = 0; head[8] = 0; head[9] = 0
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12)
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18)
  fs.writeFileSync('build/icon.ico', Buffer.concat([head, png]))
  fs.writeFileSync('build/icon.png', png)
  app.quit()
})
