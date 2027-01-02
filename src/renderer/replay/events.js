const eventFilter = document.querySelector('#event-filter')
const eventSide = document.querySelector('#event-side')
const eventSearch = document.querySelector('#event-search')
let battleRows = []

function collectEvents() {
  const aliases = new Map(report.players.map(p => [p.username, playerLabel(p)]))
  const rows = report.chat.map(row => ({ ...row, username: aliases.get(row.username) || (anonymous.checked ? '未知玩家' : row.username) }))
  for (const event of report.events || []) {
    const d = event.data || {}
    if (event.type === 'kill') {
      const killer = playerByMeta(d.killer?.meta_id)
      const victim = playerByMeta(d.victim?.meta_id)
      rows.push({
        clock: event.clock, channel: 'kill', team_id: killer?.team_id,
        username: killer ? playerLabel(killer) : '环境',
        message: '击沉了 ' + (playerLabel(victim)) + ' · ' + (victim?.ship || '')
      })
    }
    if (event.type === 'voiceline') {
      const player = playerByMeta(d.meta_id)
      const target = playerByMeta(d.data?.target_meta_id)
      rows.push({
        clock: event.clock, channel: 'voice', team_id: player?.team_id,
        username: playerLabel(player),
        message: target ? '标记了 ' + playerLabel(target) + ' · ' + target.ship : '发送了战术指令'
      })
    }
  }
  for (const hit of report.hits || []) {
    const owner = playerByMeta(hit.owner)
    const victim = playerByMeta(hit.victim)
    rows.push({
      clock: hit.clock, channel: 'hit', team_id: owner?.team_id,
      username: playerLabel(owner), message: '命中 ' + (victim?.ship || '未知目标')
    })
  }
  return rows.sort((a, b) => a.clock - b.clock)
}

const eventLabels = { hit: '命中', kill: '击沉', voice: '指令', consumable: '消耗品' }
let filteredRows = []
function filterEvents() {
  const type = eventFilter.value
  const side = eventSide.value
  const query = eventSearch.value.trim().toLowerCase()
  const self = report?.players.find(p => p.relation === 0)
  const selfName = self && playerLabel(self)
  filteredRows = battleRows.filter(row => {
    const kind = eventLabels[row.channel] ? row.channel : 'chat'
    if (!type && kind === 'hit') return false
    if (type && type !== 'all' && kind !== type) return false
    if (side === 'self' && row.username !== selfName) return false
    if (side === 'ally' && row.team_id !== report.selfTeam) return false
    if (side === 'enemy' && row.team_id !== 1 - report.selfTeam) return false
    return !query || (row.username + ' ' + row.message).toLowerCase().includes(query)
  })
  lastEventIndex = -2
  if (report) renderChat(report.minimap.frames[frameIndex]?.clock || 0)
}
eventFilter.onchange = eventSide.onchange = eventSearch.oninput = filterEvents
document.getElementById('chat').onclick = event => {
  const line = event.target.closest('[data-clock]')
  if (line) seekTo(Number(line.dataset.clock))
}

function renderStats(player) {
  const stats = player.stats
  if (!stats) return ''
  const totals = [['侦察伤害', stats.spotting], ['潜在伤害', stats.potential],
    ['占领', stats.capture], ['防守', stats.defense]]
  const summary = totals.filter(([, n]) => n != null)
    .map(([key, n]) => key + ' ' + fmtNum(n)).join('　')
  const lines = [summary]
  const ribbons = Object.entries(stats.ribbons || {}).filter(([, count]) => count > 0)
  if (ribbons.length) lines.push('勋带：' + ribbons.map(([name, count]) => name + ' × ' + fmtNum(count)).join(' · '))
  const lost = Object.entries(stats.planesLostByType || {}).filter(([, n]) => n > 0)
  if (lost.length) lines.push('飞机损失：' + lost.map(([name, count]) => name + ' × ' + fmtNum(count)).join(' · '))
  if (stats.planesKilledByFighter > 0) lines.push('战斗机击落：' + fmtNum(stats.planesKilledByFighter))
  if (stats.contributions) {
    const [trade, dpm, spot, tank] = stats.contributions
    lines.push('效率分 ' + fmtNum(stats.efficiency) + '　个人战力 ' + fmtNum(stats.power) +
      '（含胜利加分 ' + fmtNum(stats.victoryBonus) + '）')
    lines.push('换血 ' + trade + ' · 分均伤害 ' + dpm + ' · 侦察 ' + spot + ' · 潜伤转化 ' + tank +
      ' · 舰艇击落 ' + fmtNum(stats.planesKilled))
  }
  for (const item of stats.salvos || []) {
    lines.push(item.name + ' 命中 ' + fmtNum(item.hits) + ' / ' + fmtNum(item.fired) + '（' +
      (item.hits * 100 / item.fired).toFixed(1) + '%）')
  }
  for (const [label, entries] of [['造成伤害', stats.dealt], ['承受伤害', stats.received]]) {
    if (!entries.length) continue
    lines.push(label + '：' + entries.map(item => item.name + ' ' + fmtNum(item.value)).join(' · '))
  }
  const kills = (report.events || []).filter(e => e.type === 'kill' && e.data?.killer?.meta_id === player.meta_id)
  const links = kills.map(e => '<button type="button" data-jump="' + Number(e.clock) + '">' +
    fmtTime(e.clock) + ' 击沉 ' + escapeHtml(playerLabel(playerByMeta(e.data.victim?.meta_id))) + '</button>')
  return lines.filter(Boolean).join('<br>') + '<div class="kill-links">' + links.join('') + '</div>'
}
detailEl.onclick = event => {
  const jump = event.target.closest('[data-jump]')
  if (jump) seekTo(Number(jump.dataset.jump))
}
