const { app, dialog, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { analyzeReplay, SAMPLE } = require('../replay/replay-analyze')

const { prune } = require('../replay/cache')

const { refresh } = require('../replay/game-data')

async function analyze(file, cache, archive) {
  try {
    return await analyzeReplay(file, cache, archive)
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) }
  }
}

function registerIpc(win, panel) {
  const archive = path.join(app.getPath('userData'), 'local-game-data')
  refresh(archive).catch(err => console.warn('游戏数据扫描失败', err.message))
  const cacheDir = path.join(app.getPath('userData'), 'local-replay-cache')
  const historyFile = path.join(app.getPath('userData'), 'replay-history.json')
  let recent = []
  try {
    const entries = JSON.parse(fs.readFileSync(historyFile, 'utf8'))
    if (Array.isArray(entries)) recent = entries.filter(file => typeof file === 'string' && /\.wowsreplay$/i.test(file)).slice(0, 15)
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('读取本地回放历史失败', err.message)
  }
  function saveRecent(files) {
    recent = files
    try {
      fs.writeFileSync(historyFile, JSON.stringify(recent))
    } catch (err) {
      console.warn('保存本地回放历史失败', err.message)
    }
  }
  const handlers = new Set()
  const listeners = new Map()

  function fromSite(event) {
    return event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
  }

  function fromPanel(event) {
    return panel.owns(event.sender) && event.senderFrame === event.sender.mainFrame &&
      event.sender.getURL().startsWith('file:')
  }

  function handle(channel, allowed, action) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!allowed(event)) throw new Error('此页面无权调用 ' + channel)
      return action(...args)
    })
    handlers.add(channel)
  }

  function listen(channel, allowed, action) {
    const listener = (event, value) => {
      if (allowed(event)) action(value, event)
    }
    ipcMain.on(channel, listener)
    listeners.set(channel, listener)
  }

  function remember(files) {
    const valid = [...new Set(files)].filter(f =>
      typeof f === 'string' && /\.wowsreplay$/i.test(f) && fs.statSync(f, { throwIfNoEntry: false })?.isFile())
    if (!valid.length || valid.length > 15) throw new Error('请选择 1 至 15 个有效的本地回放文件')
    saveRecent([...new Set([...valid, ...recent])].slice(0, 15))
    return valid
  }
  const live = require('../live/controller').createLive(app.getPath('userData'), archive, state => {
    const view = panel.state()
    if (view.visible && view.kind === 'live') panel.contents()?.send('live:state', state)
    if (!win.isDestroyed()) win.webContents.send('live:hint', !!state.battle && !state.battle.finished)
  })
  const liveOnly = event => fromPanel(event) && panel.ownsLive(event.sender)
  handle('live:get', liveOnly, live.state)
  handle('live:set', liveOnly, input => live.configure({ enabled:input.enabled, columns:input.columns, region:input.region }))
  handle('live:clean', liveOnly, live.clean)
  handle('live:folder', liveOnly, async () => {
    const pick = await dialog.showOpenDialog(win, { title:'选择游戏安装目录或 replays 目录', properties:['openDirectory'] })
    if (pick.canceled) return live.state()
    const dir = pick.filePaths[0]
    const folder = path.basename(dir).toLowerCase()==='replays' ? dir : path.join(dir,'replays')
    if (!fs.statSync(folder,{throwIfNoEntry:false})?.isDirectory()) throw new Error('没有找到 replays 目录')
    return live.configure({folder})
  })

  handle('replay:drop', fromPanel, files => remember(files))
  handle('replay:snapshot', fromPanel, async () => {
    const contents = panel.contents()
    const image = await contents.capturePage()
    const result = await dialog.showSaveDialog(win, {
      defaultPath: '战斗回放.png', filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    })
    if (result.canceled || !result.filePath) return false
    await fs.promises.writeFile(result.filePath, image.toPNG())
    return true
  })
  handle('replay:copy', fromPanel, async file => {
    if (file !== SAMPLE && !recent.includes(file)) throw new Error('请重新选择回放文件')
    const result = await dialog.showSaveDialog(win, {
      defaultPath: path.basename(file), filters: [{ name: '战舰世界回放', extensions: ['wowsreplay'] }]
    })
    if (result.canceled || !result.filePath || result.filePath === file) return false
    await fs.promises.copyFile(file, result.filePath)
    return true
  })
  handle('replay:pick', fromPanel, async (mode = 'single') => {
    const merge = mode === 'merge'
    const result = await dialog.showOpenDialog(win, {
      title: merge ? '选择同一场战斗的多个视角' : '选择回放文件',
      properties: mode === 'single' ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: [{ name: '战舰世界回放', extensions: ['wowsreplay'] }]
    })
    if (result.canceled || !result.filePaths.length) return ''
    if (merge && result.filePaths.length < 2) throw new Error('合并至少需要两个不同视角的回放')
    const files = remember(result.filePaths)
    return mode === 'single' ? files[0] : files
  })
  handle('replay:recent', fromPanel, () => recent)
  handle('replay:clear-recent', fromPanel, async () => {
    saveRecent([])
    await prune(cacheDir, true).catch(err => {
      if (err.code !== 'ENOENT') throw err
    })
  })
  handle('replay:stats', fromPanel, ({requestId,region,players}) => {
    const sender = panel.contents()
    if (!sender) return
    const publish = (rows,network) => {
      if (!sender.isDestroyed() && panel.owns(sender)) {
        sender.send('replay:stats',{requestId,rows,network})
      }
    }
    live.replayStats(region,players,publish)?.catch(err=>{
      if (err.name!=='AbortError') publish([],'战绩暂不可用')
    })
  })
  handle('replay:analyze', fromPanel, file => {
    const paths = Array.isArray(file) ? file : [file]
    if (!paths.length || paths.length > 15 || paths.some(p => !recent.includes(p))) return { ok: false, message: '请重新选择本地回放文件' }
    return analyze(file, cacheDir, archive)
  })
  handle('replay:sample', fromPanel, () => analyze(SAMPLE))
  handle('record:open', fromPanel, async (payload) => {
    const accountId = Number(payload && payload.accountId)
    const server = String(payload && payload.server || '').trim().toLowerCase()
    if (!['cn', 'asia', 'eu', 'na', 'ru'].includes(server) || !Number.isInteger(accountId) || accountId <= 0) {
      throw new Error('无法打开战绩查询')
    }
    const current = win.webContents.getURL()
    if (!current.startsWith('http')) throw new Error('站点未打开，无法跳转战绩查询')
    panel.closeLocal()
    const hash = '#record?' + new URLSearchParams({ tab: 'info', server, accountId: String(accountId) }).toString()
    await win.webContents.executeJavaScript('location.hash = ' + JSON.stringify(hash))
    return true
  })

  handle('local:open', fromSite, async (kind) => {
    await panel.openLocal(kind)
    return panel.state()
  })
  handle('local:close', fromSite, () => {
    panel.closeLocal()
    return panel.state()
  })
  listen('local:rect', fromSite, panel.updateRect)
  listen('local:theme', fromSite, panel.updateTheme)
  listen('local:host-request', fromPanel, (_value, event) => panel.notifySender(event.sender, 'request'))

  win.once('closed', () => {
    live.close()
    for (const channel of handlers) ipcMain.removeHandler(channel)
    for (const [channel, listener] of listeners) ipcMain.off(channel, listener)
  })
}

module.exports = { registerIpc }
