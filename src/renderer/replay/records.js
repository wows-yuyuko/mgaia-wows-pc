// Keep current account statistics separate from the recorded battle and its scores.
let recordStatus = ''
function loadRecords(result, requestId) {
  const region = replayServer()
  const players = []
  for (const p of result.players) {
    if (p.is_bot || !Number(p.account_id) || !p.shipId) continue
    players.push({account:Number(p.account_id),shipId:p.shipId})
  }
  recordStatus = !region ? '区服未知' : players.length ? '查询中' : '无可查询玩家'
  if (!region || !players.length) return
  replayDesktop.replayStats({requestId,region,players}).catch(()=>{
    if (report !== result || requestId !== latestRequest) return
    recordStatus = '战绩暂不可用'
    updateRecords()
  })
}

replayDesktop.onReplayStats(({requestId,rows,network})=>{
  if (!report || requestId!==latestRequest) return
  recordStatus = network || '查询中'
  const byAccount = new Map(rows.map(row=>[row.account,row]))
  for (const p of report.players) {
    const row = byAccount.get(Number(p.account_id))
    if (row && row.shipId===p.shipId) p.record = row
  }
  updateRecords()
})

function updateRecords() {
  for (const row of teamsEl.querySelectorAll('tr[data-meta]')) {
    paintRecord(row,playerByMeta(Number(row.dataset.meta)))
  }
  paintRecordDetail(playerByMeta(selectedMeta) || report.players.find(p=>p.relation===0))
}

function recordMessage(p) {
  if (p.record?.stats?.hidden) return '隐藏战绩'
  if (p.is_bot) return '电脑'
  if (!Number(p.account_id)) return '无账号'
  if (!p.shipId) return '舰船未知'
  return ''
}

function paintRecord(row,p) {
  if (!p) return
  const name = row.querySelector('.record-name')
  const line = row.querySelector('.record-pr')
  const stats = p.record?.stats
  const note = recordMessage(p)
  name.style.color = note ? '' : stats?.summary?.prColor || ''
  line.replaceChildren()
  line.removeAttribute('title')
  if (note || (!stats?.summary && !stats?.ship)) {
    line.textContent = note || p.record?.lookup?.summary || recordStatus
    return
  }
  for (const kind of ['summary','ship']) {
    const info = stats?.[kind]
    const span = document.createElement('span')
    const missing=kind==='ship' && !info && stats?.shipsTime
    span.textContent = Number.isFinite(info?.pr) ? String(info.pr) : missing ? p.record?.lookup?.ship || '暂无记录' : '—'
    span.style.color = info?.prColor || ''
    line.append(kind==='summary'?'PR ':' / ',span)
  }
  line.title = '随机战总览 PR / 当前舰船 PR'
}

function paintRecordDetail(p) {
  const box = detailEl.querySelector('.record-detail')
  if (!box || !p) return
  box.replaceChildren()
  const note = recordMessage(p)
  if (note) { box.textContent = note; return }
  const stats = p.record?.stats
  for (const kind of ['summary','ship']) {
    const row = document.createElement('div')
    const info = stats?.[kind]
    row.textContent = kind==='summary' ? '随机战总览 · ' : '随机战单舰 · '
    if (!info) {
      row.append(p.record?.lookup?.[kind] || (stats?.shipsTime && kind==='ship' ? '暂无记录' : recordStatus))
    } else {
      const win = Number.isFinite(info.win) ? info.win.toFixed(2)+'%' : '—'
      const damage = Number.isFinite(info.damage) ? fmtNum(Math.round(info.damage)) : '—'
      row.append(fmtNum(info.battle)+' 场 · 胜率 '+win+' · 场均伤害 '+damage+' · PR ')
      const score = document.createElement('b')
      score.textContent = info.prNote || (Number.isFinite(info.pr) ? String(info.pr) : '—')
      score.style.color = info.prColor || ''
      row.append(score)
      if (info.excluded) row.append('（排除 '+info.excluded+' 场）')
      const at = kind==='summary' ? stats.summaryTime : stats.shipsTime
      if (at) row.append(' · 更新于 '+new Date(at).toLocaleString('zh-CN'))
    }
    box.append(row)
  }
}
