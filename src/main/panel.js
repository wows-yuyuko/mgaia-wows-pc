const { BrowserView, screen } = require('electron')
const path = require('path')
const { requestMeasurement, mountMenu } = require('../inject/site')

const PRELOAD = path.join(__dirname, '..', 'preload', 'panel.js')

function createPanel(mainWindow) {
  const views = { live: null, replay: null }
  const loadJobs = { live: null, replay: null }
  let panel = null
  let panelKind = ''
  let panelVisible = false
  let lastRect = null
  let hostTheme = 'light'
  let hostSeq = 0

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

  // 去掉左侧菜单后的可用内容区尺寸（网站 CSS 像素）
  function contentAreaSize() {
    if (lastRect && lastRect.width >= 80 && lastRect.height >= 80) {
      return { width: Math.round(lastRect.width), height: Math.round(lastRect.height) }
    }
    if (panel && !panel.webContents.isDestroyed()) {
      const b = panel.getBounds()
      return { width: b.width, height: b.height }
    }
    return { width: 0, height: 0 }
  }

  function layoutPayload(reason, view) {
    const size = contentAreaSize()
    const bounds = view.getBounds()
    hostSeq += 1
    return {
      seq: hostSeq,
      reason: reason || 'change',
      width: size.width,
      height: size.height,
      viewWidth: bounds.width,
      viewHeight: bounds.height,
      theme: hostTheme,
      maximized: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
      fullScreen: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen())
    }
  }

  // 外层 -> 主进程 -> 内页：告诉本地页窗口/内容区/主题变了，需要重新布局
  function notifyView(view, reason) {
    if (!view || view.webContents.isDestroyed()) return
    view.webContents.send('local:host-layout', layoutPayload(reason, view))
  }

  function notifyPanel(reason) {
    if (!panel || !panelVisible) return
    notifyView(panel, reason)
  }

  function notifySender(sender, reason) {
    const view = Object.values(views).find(item => item && item.webContents === sender)
    notifyView(view, reason)
  }

  function themeColor() {
    return hostTheme === 'dark' ? '#0f1722' : '#edf4fb'
  }

  function applyPanelBackground() {
    const color = themeColor()
    for (const view of Object.values(views)) {
      if (!view) continue
      try { view.setBackgroundColor(color) } catch (_) {}
    }
  }

  // 窗口变化后，让外层页面重新量一次内容区；它回报 local:rect 后再通知内页。
  // 同时先按已知尺寸通知一次，避免外层没有回报时内页收不到。
  function onWindowChanged(reason) {
    applyPanelBounds()
    notifyPanel(reason)
    if (mainWindow && !mainWindow.isDestroyed()) {
      requestMeasurement(mainWindow)
    }
  }

  function pageFor(kind) {
    return kind === 'live'
      ? path.join(__dirname, '..', 'renderer', 'live', 'live.html')
      : path.join(__dirname, '..', 'renderer', 'replay', 'replay.html')
  }

  function ensureView(kind) {
    if (views[kind]) return views[kind]
    const view = new BrowserView({
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    try { view.setBackgroundColor(themeColor()) } catch (_) {}
    view.webContents.on('did-finish-load', () => notifyView(view, 'load'))
    views[kind] = view
    return view
  }

  async function ensureLoaded(kind) {
    const view = ensureView(kind)
    if (!loadJobs[kind]) {
      loadJobs[kind] = view.webContents.loadFile(pageFor(kind)).catch((err) => {
        loadJobs[kind] = null
        throw err
      })
    }
    await loadJobs[kind]
    return view
  }

  function hideView(view) {
    if (!view) return
    notifyView(view, 'hide')
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.removeBrowserView(view) } catch (_) {}
    }
  }

  async function openLocal(kind) {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const next = kind === 'live' ? 'live' : 'replay'
    if (panelVisible && panelKind === next) {
      closeLocal()
      return
    }
    const view = await ensureLoaded(next)
    if (mainWindow.isDestroyed()) return
    if (panelVisible && panel && panel !== view) hideView(panel)
    panel = view
    panelKind = next
    panelVisible = true
    if (!mainWindow.getBrowserViews().includes(view)) mainWindow.addBrowserView(view)
    applyPanelBounds()
    applyPanelBackground()
    notifyPanel('open')
    sendState()
    mountMenu(mainWindow)
  }

  function closeLocal() {
    if (!panelVisible) return
    panelVisible = false
    hideView(panel)
    sendState()
  }

  function updateRect(rect) {
    if (!rect || typeof rect.x !== 'number') return
    const changed = !lastRect || ['x', 'y', 'width', 'height'].some((k) => Math.abs((lastRect[k] || 0) - (rect[k] || 0)) > 0.5)
    lastRect = rect
    applyPanelBounds()
    if (changed) notifyPanel('content-rect')
  }

  function updateTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light'
    if (next === hostTheme) return
    hostTheme = next
    applyPanelBackground()
    notifyPanel('theme')
  }

  for (const reason of ['resize', 'resized', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore']) {
    mainWindow.on(reason, () => onWindowChanged(reason))
  }
  mainWindow.webContents.on('zoom-changed', () => onWindowChanged('zoom'))
  const onMetrics = () => onWindowChanged('display-metrics')
  screen.on('display-metrics-changed', onMetrics)
  mainWindow.once('closed', () => {
    screen.off('display-metrics-changed', onMetrics)
    for (const view of Object.values(views)) {
      if (view && !view.webContents.isDestroyed()) view.webContents.close()
    }
  })

  return {
    openLocal, closeLocal, updateRect, updateTheme, notifyPanel, notifySender, sendState,
    state: () => ({ kind: panelKind, visible: panelVisible }),
    contents: () => panel.webContents,
    ownsLive: sender => views.live?.webContents === sender,
    owns: (sender) => Object.values(views).some(view => view && sender === view.webContents)
  }
}

module.exports = { createPanel }
