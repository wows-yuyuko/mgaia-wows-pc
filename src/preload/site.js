const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('wowsDesktop', {
  openLocal: (kind) => ipcRenderer.invoke('local:open', kind),
  closeLocal: () => ipcRenderer.invoke('local:close'),
  reportRect: (rect) => ipcRenderer.send('local:rect', rect),
  // 外层网站页：上报白天/黑夜主题
  reportTheme: (theme) => ipcRenderer.send('local:theme', theme),
  onLiveHint: cb => ipcRenderer.on('live:hint', (_event, active) => cb(active)),
  onLocalState: (cb) => {
    ipcRenderer.on('local:state', (_event, state) => cb(state))
  }
})
