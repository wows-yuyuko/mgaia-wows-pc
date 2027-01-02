const chart = document.getElementById('gap-chart')
const chartReadout = document.getElementById('gap-readout')
let chartPoints = []

function renderGaps() {
  const ctx = chart.getContext('2d')
  const frames = report.minimap.frames
  const last = frames.at(-1)?.clock || 1
  chartPoints = []
  let peak = 1
  for (let i = 0; i < frames.length; i++) {
    const clock = frames[i].clock
    if (chartPoints.length && clock - chartPoints.at(-1).clock < 1 && i !== frames.length - 1) continue
    const scene = sceneAt(report.scenes || [], clock)
    const scores = scene?.scores || []
    const ally = scores.find(s => s.team_index === report.selfTeam)
    const enemy = scores.find(s => s.team_index !== report.selfTeam)
    const gap = ally && enemy ? ally.score - enemy.score : null
    const pct = teamHealth.values.map((values, side) => 100 * values[i] / (teamHealth.totals[side] || 1))
    const hp = pct[0] - pct[1]
    if (gap != null) peak = Math.max(peak, Math.abs(gap))
    chartPoints.push({ clock, hp, gap })
  }
  ctx.clearRect(0, 0, chart.width, chart.height)
  const w = chart.width
  const h = chart.height
  ctx.lineWidth = 2
  ctx.strokeStyle = '#8293a666'
  ctx.beginPath()
  ctx.moveTo(0, h / 2)
  ctx.lineTo(w, h / 2)
  ctx.stroke()
  for (const [key, scale, color] of [['gap', peak, '#e89938'], ['hp', 100, '#2783ec']]) {
    ctx.beginPath()
    ctx.strokeStyle = color
    ctx.lineWidth = 3
    for (const p of chartPoints) {
      if (p[key] != null) ctx.lineTo(p.clock / last * w, h / 2 - p[key] / scale * (h / 2 - 6))
    }
    ctx.stroke()
  }
  displayPoint(frames[frameIndex]?.clock || 0)
}

function displayPoint(clock) {
  const point = sceneAt(chartPoints, clock)
  if (!point) return
  const signed = n => (n > 0 ? '+' : '') + n
  chartReadout.textContent = fmtTime(point.clock) + '　我方血量占比差 ' + signed(point.hp.toFixed(1)) +
    ' 个百分点　积分差 ' + (point.gap == null ? '—' : signed(point.gap))
}
function chartClock(event) {
  const rect = chart.getBoundingClientRect()
  return (event.clientX - rect.left) / rect.width * (chartPoints.at(-1)?.clock || 0)
}
chart.onmousemove = event => displayPoint(chartClock(event))
chart.onclick = event => {
  // 弹窗关闭后画布已无尺寸，先在当前布局中计算目标时间。
  const clock = chartClock(event)
  statsDialog.close()
  seekTo(clock)
}

function renderIncome() {
  const block = document.getElementById('income')
  block.replaceChildren()
  const income = report.income
  if (!income) return
  const heading = document.createElement('h3')
  heading.textContent = '本人收益估算 · 按回放记录的加成计算'
  block.append(heading)
  const rows = [['类别', '基础值', '普通账号含加成', '高级账号含加成']]
  for (const item of income.rows) {
    rows.push([item.name, fmtNum(item.normal), fmtNum(item.normalTotal), fmtNum(item.boostedTotal)])
  }
  for (const values of rows) {
    const line = document.createElement('div')
    line.className = 'income-row'
    for (const value of values) {
      const span = document.createElement('span')
      span.textContent = value
      line.append(span)
    }
    block.append(line)
  }
  const costs = document.createElement('p')
  costs.textContent = '整备费用 ' + fmtNum(income.repair) + '　弹药补给 ' + fmtNum(income.supply) + ' 银币'
  block.append(costs)
}

function targetDetails(p) {
  const list = p.stats?.targets || []
  if (!list.length) return ''
  // 与 Web DamageTargets 对齐：卡片网格，伤害条按最高伤害归一，悬停看分类型明细。
  const peak = Math.max(1, ...list.map(t => t.damage || 0))
  const cards = list.map(t => {
    const opponent = report.players.find(x => String(x.account_id) === t.id || String(x.meta_id) === t.id)
    const clan = opponent && !(typeof anonymous !== 'undefined' && anonymous.checked) && opponent.clan ? '[' + opponent.clan + '] ' : ''
    const name = opponent ? clan + playerLabel(opponent) : '未知目标'
    const icon = opponent && typeof shipIcons !== 'undefined' && shipIcons[opponent.shipType]?.src
    const ship = opponent ? (icon ? '<img class="target-icon" src="' + escapeHtml(icon) + '" alt="">' : '') +
      escapeHtml((opponent.tier ? opponent.tier + ' ' : '') + (opponent.ship || '')) : ''
    const tip = (t.byType || []).map(d => d.name + '　' + fmtNum(d.value)).join('\n')
    const planes = t.planes > 0 ? '<span class="target-planes">击落 ' + fmtNum(t.planes) + '</span>' : ''
    return '<div class="target-card"' + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '>' +
      '<div class="target-name">' + escapeHtml(name) + (t.sunk ? '<span class="target-sunk">击沉</span>' : '') + '</div>' +
      '<div class="target-ship">' + ship + '</div>' +
      '<div class="target-nums"><b>' + fmtNum(t.damage) + '</b>' + planes + '</div>' +
      '<div class="target-bar"><i style="width:' + (100 * (t.damage || 0) / peak).toFixed(1) + '%"></i></div></div>'
  })
  return '<details open><summary>交战目标 · ' + list.length + '</summary><div class="target-grid">' + cards.join('') + '</div></details>'
}
