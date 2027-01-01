const sortSelect = document.getElementById('team-sort')
const anonymous = document.getElementById('anonymous')
const statsDialog = document.getElementById('stats-dialog')
const recent = document.getElementById('recent')

function playerLabel(p) {
  if (!p) return '未知玩家'
  if (!anonymous.checked) return p.username
  const side = p.team_id === report.selfTeam ? '我方' : '敌方'
  return side + '玩家' + (report.players.filter(x => x.team_id === p.team_id).indexOf(p) + 1)
}

function sortValue(p) {
  return p[sortSelect.value] ?? p.stats?.[sortSelect.value] ?? 0
}
sortSelect.onchange = () => {
  if (!report) return
  renderTeams()
  teamsEl.scrollTop = 0
}

function renderBattleStats() {
  const container = document.getElementById('stats-content')
  container.replaceChildren()
  const max = Math.max(1, ...report.players.map(p => p.damage))
  for (const id of [report.selfTeam, 1 - report.selfTeam]) {
    const players = report.players.filter(p => p.team_id === id).sort((a, b) => b.damage - a.damage)
    const title = document.createElement('h3')
    title.textContent = (id === report.selfTeam ? '我方' : '敌方') + ' · 总伤害 ' + fmtNum(players.reduce((s, p) => s + p.damage, 0))
    container.append(title)
    function addRow(values, player) {
      const row = document.createElement('div')
      row.className = 'stat-row'
      values.forEach((value, index) => {
        const cell = document.createElement('span')
        cell.textContent = value
        cell.title = value
        if (player && index === 2) {
          cell.className = 'bar'
          cell.style.setProperty('--ratio', player.damage / max * 100 + '%')
        }
        row.append(cell)
      })
      container.append(row)
    }
    addRow(['玩家', '战舰', '整局伤害', '侦察伤害', '潜在伤害', '经验'])
    for (const p of players) addRow([playerLabel(p), p.ship, fmtNum(p.damage),
      fmtNum(p.stats?.spotting), fmtNum(p.stats?.potential), fmtNum(p.exp)], p)
  }
}
document.getElementById('battle-stats').onclick = () => {
  if (!report) return
  stop()
  renderBattleStats()
  renderGaps()
  renderIncome()
  statsDialog.showModal()
}

async function renderRecent() {
  const paths = await replayDesktop.recent()
  recent.replaceChildren(new Option('最近回放', ''))
  paths.forEach((file, i) => {
    const label = anonymous.checked ? '本地回放 ' + (i + 1) : file.split(/[\\/]/).pop()
    recent.add(new Option(label, file))
  })
  if (paths.length) recent.add(new Option('清空历史记录', 'clear'))
}
recent.onchange = async () => {
  const file = recent.value
  recent.value = ''
  if (file === 'clear') {
    await replayDesktop.clearRecent()
    renderRecent()
  } else if (file) show(replayDesktop.open(file), file)
}
renderRecent()

anonymous.onchange = () => {
  renderRecent()
  if (!report) return
  statusEl.title = anonymous.checked ? '' : report.file
  statusEl.textContent = anonymous.checked ? '本地回放' : report.file.split(/[\\/]/).pop()
  renderSummary()
  renderTeams()
  renderDetail()
  battleRows = collectEvents()
  filterEvents()
  draw()
}
