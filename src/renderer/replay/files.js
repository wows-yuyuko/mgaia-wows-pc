// 本地文件从系统对话框或 Electron 的 File 对象进入主进程。
const fileMenu = document.getElementById('file-menu')
let batchRunning = false
async function localAction(action) {
  fileMenu.open = false
  document.getElementById('layer-menu').open = false
  try {
    await action()
  } catch (err) {
    statusEl.textContent = err.message
  }
}

async function parseBatch(files) {
  if (batchRunning) return
  batchRunning = true
  const controls = document.querySelectorAll('.actions button, #recent')
  controls.forEach(control => { control.disabled = true })
  try {
    let parsed = 0
    const result = await replayDesktop.batch(files, async data => {
      await show(data, '', false)
      parsed++
    })
    if (!result) return
    if (parsed && report) loadRecords(report,latestRequest)
    statusEl.textContent = '本地解析完成 ' + parsed + ' / ' + result.count +
      ' · 可从最近回放重新打开' + (result.errors.length ? ' · ' + result.errors.join('；') : '')
    statusEl.title = statusEl.textContent
  } finally {
    batchRunning = false
    controls.forEach(control => { control.disabled = false })
  }
}

document.getElementById('batch').onclick = () => localAction(() => parseBatch())
document.getElementById('copy-file').onclick = () => localAction(async () => {
  if (report && await replayDesktop.copy(report.file)) statusEl.textContent = '已另存原始回放'
})
document.getElementById('snapshot').onclick = () => localAction(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  if (await replayDesktop.snapshot()) statusEl.textContent = '已保存页面截图'
})
document.addEventListener('dragover', e => {
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
})
document.addEventListener('drop', e => {
  e.preventDefault()
  const files = [...e.dataTransfer.files].filter(f => /\.wowsreplay$/i.test(f.name))
  if (files.length) localAction(() => parseBatch(files))
})

document.getElementById('share-result').onclick = () => localAction(async () => {
  if (!report) return
  const self = report.players.find(p => p.relation === 0)
  const summary = [report.mapViewName, resultText(report.matchResult), fmtTime(report.duration)]
  if (self) summary.push(playerLabel(self), self.ship, '伤害 ' + fmtNum(self.damage),
    '击沉 ' + self.kills, '经验 ' + fmtNum(self.exp))
  await navigator.clipboard.writeText(summary.join(' · '))
  statusEl.textContent = '战报摘要已复制'
})
