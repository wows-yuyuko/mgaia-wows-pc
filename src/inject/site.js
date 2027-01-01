const fs = require('fs')
const path = require('path')
const INJECT = fs.readFileSync(path.join(__dirname, 'inject.js'), 'utf8')
const INJECT_CSS = fs.readFileSync(path.join(__dirname, 'web.css'), 'utf8')

async function injectSite(win, sendState) {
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

function requestMeasurement(win) {
  win.webContents.executeJavaScript('window.__wdReport && window.__wdReport()').catch(() => {})
}

function mountMenu(win) {
  win.webContents.executeJavaScript('window.__wdMount && window.__wdMount()').catch(() => {})
}

module.exports = { injectSite, requestMeasurement, mountMenu }
