const { app, BrowserWindow } = require('electron')
const path = require('path')
const { injectSite } = require('../inject/site')
const { createPanel } = require('./panel')
const { registerIpc } = require('./ipc')

const DEFAULT_WEB_URL = 'https://wows.shinoaki.com/'
const PLACEHOLDER = path.join(__dirname, '..', 'renderer', 'placeholder', 'index.html')
const PRELOAD = path.join(__dirname, '..', 'preload', 'site.js')

function targetUrl() {
  const fromEnv = (process.env.WEB_URL || '').trim()
  return fromEnv || DEFAULT_WEB_URL
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 1000,
    minWidth: 1200,
    minHeight: 600,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  const panel = createPanel(win)
  registerIpc(win, panel)

  const url = targetUrl()
  let showingPlaceholder = false

  const showPlaceholder = (reason) => {
    if (showingPlaceholder || win.isDestroyed()) return
    showingPlaceholder = true
    console.warn('[wows-desktop] 站点加载失败，显示占位页：', reason)
    win.loadFile(PLACEHOLDER, { query: { url, reason: String(reason || '') } }).catch((err) => {
      console.error('[wows-desktop] 占位页也无法加载：', err)
    })
  }

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || showingPlaceholder) return
    showPlaceholder(`${errorDescription} (${errorCode}) ${validatedURL || ''}`)
  })
  win.webContents.on('did-finish-load', () => injectSite(win, panel.sendState))

  win.loadURL(url).catch((err) => {
    showPlaceholder(err && err.message ? err.message : err)
  })

  return win
}

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
