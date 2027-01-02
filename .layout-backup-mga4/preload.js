const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('wowsDesktop', {
  pickReplay: () => ipcRenderer.invoke('replay:pick'),
  analyzeReplay: (file) => ipcRenderer.invoke('replay:analyze', file),
  analyzeSample: () => ipcRenderer.invoke('replay:sample'),
  openLocal: (kind) => ipcRenderer.invoke('local:open', kind),
  closeLocal: () => ipcRenderer.invoke('local:close'),
  reportRect: (rect) => ipcRenderer.send('local:rect', rect),
  onLocalState: (cb) => {
    ipcRenderer.on('local:state', (_event, state) => cb(state))
  }
})
