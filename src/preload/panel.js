const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('wowsDesktop', {
  liveState: () => ipcRenderer.invoke('live:get'),
  liveSettings: input => ipcRenderer.invoke('live:set', input),
  liveFolder: () => ipcRenderer.invoke('live:folder'),
  liveClean: () => ipcRenderer.invoke('live:clean'),
  onLive: fn => ipcRenderer.on('live:state', (_, value) => fn(value)),
  pickReplay: mode => ipcRenderer.invoke('replay:pick', mode),
  dropped: files => ipcRenderer.invoke('replay:drop', files.map(file => webUtils.getPathForFile(file))),
  snapshot: () => ipcRenderer.invoke('replay:snapshot'),
  copyReplay: file => ipcRenderer.invoke('replay:copy', file),
  recentReplays: () => ipcRenderer.invoke('replay:recent'),
  clearRecent: () => ipcRenderer.invoke('replay:clear-recent'),
  analyzeReplay: (file) => ipcRenderer.invoke('replay:analyze', file),
  analyzeSample: () => ipcRenderer.invoke('replay:sample'),
  replayStats: payload => ipcRenderer.invoke('replay:stats', payload),
  onReplayStats: cb => ipcRenderer.on('replay:stats', (_, data) => cb(data)),
  openRecord: payload => ipcRenderer.invoke('record:open', payload),
  // 本地回放页：接收外层的可用内容区尺寸和主题
  onHostLayout: (cb) => {
    ipcRenderer.on('local:host-layout', (_event, payload) => cb(payload))
  },
  requestHostLayout: () => ipcRenderer.send('local:host-request')
})
