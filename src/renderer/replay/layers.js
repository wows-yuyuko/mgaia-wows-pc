// 回放扩展图层与船舶共用同一时间轴；世界坐标 X 向右，Z 向上。
const layerOptions = {
  caps: '占领点', planes: '飞机', torpedoes: '鱼雷', smoke: '烟幕',
  fighters: '战斗机区域', buffs: '增益区域', weather: '天气区域',
  shots: '炮线', trails: '航迹', ships: '舰名', users: '玩家名', skills: '消耗品',
  hidden: '失去视野的战舰', sunk: '沉船', grid: '网格'
}
const layerFlags = { ...Object.fromEntries(Object.keys(layerOptions).map(key => [key, true])),
  users: false, trails: false, grid: false, ...JSON.parse(localStorage.getItem('replayLayers') || '{}') }
const layerPanel = document.querySelector('#layers')
for (const [key, text] of Object.entries(layerOptions)) {
  const label = document.createElement('label')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = layerFlags[key]
  input.onchange = () => {
    layerFlags[key] = input.checked
    localStorage.setItem('replayLayers', JSON.stringify(layerFlags))
    if (report) draw()
  }
  label.append(input, text)
  layerPanel.append(label)
}

// 比例和颜色只影响地图绘制，保留战斗坐标和计时。
const mapPreferences = {
  icon: [100, 60, 180, '舰艇图标'],
  font: [100, 70, 170, '标注字号'],
  plane: [100, 60, 180, '飞机图标'],
  smoke: [100, 50, 170, '烟幕半径'],
  trail: [18, 5, 100, '炮线长度']
}
function layerRatio(key) {
  return layerFlags[key] / 100
}
for (const [key, [initial, min, max, label]] of Object.entries(mapPreferences)) {
  const row = document.createElement('label')
  row.className = 'map-range'
  const slider = document.createElement('input')
  slider.type = 'range'
  slider.min = min
  slider.max = max
  slider.value = layerFlags[key] ?? initial
  layerFlags[key] = Number(slider.value)
  const value = document.createElement('output')
  value.textContent = slider.value + '%'
  slider.oninput = () => {
    layerFlags[key] = Number(slider.value)
    value.textContent = slider.value + '%'
    if (report) draw()
  }
  slider.onchange = () => localStorage.setItem('replayLayers', JSON.stringify(layerFlags))
  row.append(label, slider, value)
  layerPanel.append(row)
}
function sceneAt(scenes, clock) {
  let start = 0
  let end = scenes.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (scenes[mid].clock <= clock) start = mid + 1
    else end = mid
  }
  return scenes[start - 1]
}

const scoreEl = document.querySelector('#battle-score')
function drawScene(frame, w, h, k) {
  const scene = sceneAt(report.scenes || [], frame.clock)
  if (!scene) return
  const scores = new Map(scene.scores.map(s => [s.team_index, s.score]))
  const score = side => scores.get(side) ?? '—'
  const value = '我方 ' + score(report.selfTeam) + '  ·  ' + fmtTime(scene.timeLeft ?? 0) + '  ·  敌方 ' + score(1 - report.selfTeam)
  if (scoreEl.textContent !== value) scoreEl.textContent = value
  const sideColor = team => team === report.selfTeam ? '#52e0b4' : team === 1 - report.selfTeam ? '#ff7979' : '#e2e9f1'
  const size = report.spaceSize || 1600
  const point = (x, z) => [(0.5 + x / size) * w, (0.5 - z / size) * h]
  ctx.save()
  ctx.lineWidth = Math.max(1, k * 1.6)
  ctx.font = 'bold ' + Math.max(10, 14 * k) + 'px sans-serif'
  ctx.textAlign = 'center'
  if (layerFlags.grid) {
    ctx.strokeStyle = '#ffffff33'
    for (let i = 1; i < 10; i++) {
      ctx.beginPath()
      ctx.moveTo(w * i / 10, 0)
      ctx.lineTo(w * i / 10, h)
      ctx.moveTo(0, h * i / 10)
      ctx.lineTo(w, h * i / 10)
      ctx.stroke()
    }
  }
  function circle(zone, color, label) {
    if (!Number.isFinite(zone.x) || !Number.isFinite(zone.z)) return
    const [x, y] = point(zone.x, zone.z)
    const radius = (zone.radius || 30) * w / size
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.fillStyle = color + '23'
    ctx.strokeStyle = color
    ctx.fill()
    ctx.stroke()
    if (label) {
      ctx.fillStyle = color
      ctx.fillText(label, x, y + 4 * k)
    }
    if (zone.progress > 0) {
      ctx.beginPath()
      ctx.strokeStyle = sideColor(zone.invader_team)
      ctx.lineWidth = 4 * k
      ctx.arc(x, y, radius, -Math.PI / 2, (2 * zone.progress - 0.5) * Math.PI)
      ctx.stroke()
      ctx.lineWidth = Math.max(1, k * 1.6)
    }
  }
  if (layerFlags.caps) for (const c of scene.caps) {
    if (c.is_enabled) circle(c, sideColor(c.team_id), String.fromCharCode(65 + c.index))
  }
  if (layerFlags.smoke) for (const s of scene.smoke) circle({ ...s, radius: s.radius * layerRatio('smoke') }, '#cfdae8')
  if (layerFlags.fighters) for (const f of scene.fighters) circle(f, sideColor(f.team_id), '✈')
  if (layerFlags.buffs) for (const b of scene.buffs) circle(b, '#f8cc68', '+')
  if (layerFlags.weather) for (const zone of scene.weather) circle(zone, '#a5b4fc')
  if (layerFlags.planes) for (const p of scene.planes) {
    ctx.font = 'bold ' + Math.max(10, 14 * k * layerRatio('plane')) + 'px sans-serif'
    ctx.fillStyle = sideColor(p.team_id)
    ctx.fillText('✈' + (p.count || ''), ...point(p.x, p.z))
  }
  if (layerFlags.torpedoes) for (const t of scene.torpedoes) {
    const dt = frame.clock - t.start
    const x = t.x + t.dx * dt
    const z = t.z + t.dz * dt
    ctx.strokeStyle = sideColor(playerByMeta(t.owner)?.team_id)
    ctx.beginPath()
    ctx.moveTo(...point(x, z))
    ctx.lineTo(...point(x - t.dx * 1.5, z - t.dz * 1.5))
    ctx.stroke()
  }
  if (layerFlags.trails) {
    const previous = new Map()
    ctx.globalAlpha = 0.55
    for (let i = frameIndex; i >= 0; i -= 12) {
      const past = report.minimap.frames[i]
      if (frame.clock - past.clock > 35) break
      for (const e of past.entities) {
        if (shipSunk(e.meta_id, past.clock) || e.visible === false) { previous.delete(e.meta_id); continue }
        const xy = mapPoint(e.x, e.y, w, h)
        const last = previous.get(e.meta_id)
        if (last) {
          ctx.strokeStyle = sideColor(e.team_id)
          ctx.beginPath()
          ctx.moveTo(last.x, last.y)
          ctx.lineTo(xy.x, xy.y)
          ctx.stroke()
        }
        previous.set(e.meta_id, xy)
      }
    }
  }
  ctx.restore()
}

function seekTo(clock) {
  if (!report) return
  stop()
  const frames = report.minimap.frames
  let start = 0
  let end = frames.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (frames[mid].clock < clock) start = mid + 1
    else end = mid
  }
  setFrame(start)
}

function pickShip(event) {
  if (!report) return
  const rect = canvas.getBoundingClientRect()
  const frame = report.minimap.frames[frameIndex]
  let distance = 18
  let target = null
  for (const e of frame?.entities || []) {
    const sunk = shipSunk(e.meta_id, frame.clock)
    if (!layerFlags.sunk && sunk || !layerFlags.hidden && !sunk && e.visible === false) continue
    const pos = mapPoint(e.x, e.y, rect.width, rect.height)
    const delta = Math.hypot(pos.x - event.clientX + rect.left, pos.y - event.clientY + rect.top)
    if (delta < distance) {
      target = playerByMeta(e.meta_id)
      distance = delta
    }
  }
  canvas.title = target ? playerLabel(target) + ' · ' + target.ship : ''
  if (target && event.type === 'click') {
    selectedMeta = target.meta_id
    renderTeams()
    renderDetail()
    draw()
    teamsEl.querySelector('tr.active')?.scrollIntoView({ block: 'nearest' })
  }
}

canvas.addEventListener('mousemove', pickShip)
canvas.addEventListener('click', pickShip)
const layerMenu = document.getElementById('layer-menu')
document.addEventListener('pointerdown', event => {
  if (!layerMenu.open || layerMenu.contains(event.target)) return
  layerMenu.open = false
})
document.getElementById('expand').onclick = () => {
  const expanded = mapPane.classList.toggle('expanded')
  document.getElementById('expand').textContent = expanded ? '还原地图' : '放大地图'
  layoutColumns()
  draw()
}
document.addEventListener('keydown', event => {
  if (statsDialog.open) return
  if (event.code === 'Escape' && mapPane.classList.contains('expanded')) document.getElementById('expand').click()
  if (event.target.closest('select, input, textarea, summary')) return
  if (event.code === 'Space' && !event.target.closest('button')) {
    event.preventDefault()
    if (playing) stop()
    else play()
  }
  if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    event.preventDefault()
    seekTo(report?.minimap.frames[frameIndex]?.clock + (event.code === 'ArrowLeft' ? -10 : 10))
  }
})
