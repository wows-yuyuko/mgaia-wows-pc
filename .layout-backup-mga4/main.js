const { app, BrowserWindow, BrowserView, dialog, ipcMain, screen } = require('electron')
const fs = require('fs')
const path = require('path')
const { analyzeReplay, SAMPLE } = require('../parser/replay-analyze')

const DEFAULT_WEB_URL = 'https://wows.shinoaki.com/'
const PLACEHOLDER = path.join(__dirname, '..', 'renderer', 'placeholder', 'index.html')
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js')
const INJECT = fs.readFileSync(path.join(__dirname, '..', 'inject', 'inject.js'), 'utf8')
const INJECT_CSS = fs.readFileSync(path.join(__dirname, '..', 'inject', 'web.css'), 'utf8')

let mainWindow = null
let panel = null
let panelKind = ''
let panelVisible = false
let panelLoaded = ''
let lastRect = null

function targetUrl() {
  const fromEnv = (process.env.WEB_URL || '').trim()
  return fromEnv || DEFAULT_WEB_URL
}

function sendState() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('local:state', { kind: panelKind, visible: panelVisible })
}

function displayScale() {
  if (!mainWindow || mainWindow.isDestroyed()) return 1
  const display = screen.getDisplayMatching(mainWindow.getBounds())
  return display.scaleFactor || 1
}

function applyPanelBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !panel || !panelVisible) return
  const zoom = mainWindow.webContents.getZoomFactor() || 1
  const scale = displayScale()
  const [width, height] = mainWindow.getContentSize()
  let rect = lastRect
  if (!rect || rect.width < 80 || rect.height < 80) {
    rect = { x: 220, y: 56, width: Math.max(320, width - 220), height: Math.max(240, height - 56) }
  }
  const factor = (mainWindow.isMaximized() || mainWindow.isFullScreen()) ? zoom / scale : zoom
  let x = Math.round(rect.x * factor)
  let y = Math.round(rect.y * factor)
  let w = Math.round(rect.width * factor)
  let h = Math.round(rect.height * factor)
  if (x + w > width) w = Math.max(1, width - x)
  if (y + h > height) h = Math.max(1, height - y)
  panel.setBounds({ x, y, width: w, height: h })

}

function ensurePanel() {
  if (panel) return panel
  panel = new BrowserView({
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  panel.setBackgroundColor('#edf4fb')
  return panel
}

function pageFor(kind) {
  return kind === 'live'
    ? path.join(__dirname, '..', 'renderer', 'pages', 'live.html')
    : path.join(__dirname, '..', 'renderer', 'pages', 'replay.html')
}

async function openLocal(kind) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const next = kind === 'live' ? 'live' : 'replay'
  if (panelVisible && panelKind === next) {
    closeLocal()
    return
  }
  const view = ensurePanel()
  panelKind = next
  panelVisible = true
  const file = pageFor(next)
  if (panelLoaded !== file) {
    panelLoaded = file
    await view.webContents.loadFile(file)
  }
  if (!mainWindow.getBrowserViews().includes(view)) mainWindow.addBrowserView(view)
  applyPanelBounds()
  sendState()
  mainWindow.webContents.executeJavaScript('window.__wdMount && window.__wdMount()').catch(() => {})
}

function closeLocal() {
  if (!panelVisible) return
  panelVisible = false
  if (mainWindow && !mainWindow.isDestroyed() && panel) {
    try { mainWindow.removeBrowserView(panel) } catch (_) {}
  }
  sendState()
}

async function injectSite(win) {
  if (!win || win.isDestroyed()) return
  const url = win.webContents.getURL()
  if (!url.startsWith('http')) return
  try {
    await win.webContents.insertCSS(INJECT_CSS)
    await win.webContents.executeJavaScript(INJECT)
    sendState()
  } catch (err) {
    console.warn('[wows-desktop] 注入本地入口失败：', err && err.message ? err.message : err)
  }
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
  mainWindow = win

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

  win.webContents.on('did-finish-load', () => {
    injectSite(win)
  })

  win.on('resize', () => applyPanelBounds())
  win.webContents.on('zoom-changed', () => applyPanelBounds())

  win.loadURL(url).catch((err) => {
    showPlaceholder(err && err.message ? err.message : err)
  })

  return win
}

ipcMain.handle('replay:pick', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow
  const result = await dialog.showOpenDialog(win, {
    title: '选择回放文件',
    properties: ['openFile'],
    filters: [{ name: '战舰世界回放', extensions: ['wowsreplay'] }]
  })
  if (result.canceled || !result.filePaths.length) return ''
  return result.filePaths[0]
})

ipcMain.handle('replay:analyze', async (_event, file) => {
  try {
    return await analyzeReplay(file)
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) }
  }
})

ipcMain.handle('replay:sample', async () => {
  try {
    return await analyzeReplay(SAMPLE)
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) }
  }
})

ipcMain.handle('local:open', async (_event, kind) => {
  await openLocal(kind)
  return { kind: panelKind, visible: panelVisible }
})

ipcMain.handle('local:close', async () => {
  closeLocal()
  return { kind: panelKind, visible: panelVisible }
})

ipcMain.on('local:rect', (_event, rect) => {
  if (!rect || typeof rect.x !== 'number') return
  lastRect = rect
  applyPanelBounds()
})

app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
