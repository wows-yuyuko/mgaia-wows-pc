const statusEl = document.getElementById('status')
const summaryEl = document.getElementById('summary')
const teamsEl = document.getElementById('teams')
const detailEl = document.getElementById('detail')
const canvas = document.getElementById('map')
const ctx = canvas.getContext('2d')
const timeline = document.getElementById('timeline')
const clockEl = document.getElementById('clock')
const playBtn = document.getElementById('play')

let report = null
let frameIndex = 0
let playing = false
let timer = null
let selectedMeta = null
const mapImg = new Image()

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('zh-CN')
}

function resultText(value) {
  if (value === 'WIN' || value === 1) return '胜利'
  if (value === 'LOSS' || value === 0) return '失败'
  if (value === 'DRAW') return '平局'
  return value || '未知'
}

function playerByMeta(id) {
  return report && report.players.find((p) => p.meta_id === id)
}

function renderSummary() {
  const self = report.players.find((p) => p.relation === 0)
  summaryEl.hidden = false
  summaryEl.innerHTML = [
    ['地图', report.mapViewName],
    ['结果', resultText(report.matchResult)],
    ['版本', report.version],
    ['时长', fmtTime(report.duration)],
    ['本人', self ? `${self.username} · ${self.ship}` : '—'],
    ['伤害', self ? fmtNum(self.damage) : '—'],
    ['解析耗时', (report.elapsedMs / 1000).toFixed(1) + ' 秒']
  ].map(([k, v]) => `<span>${k}：<b>${v}</b></span>`).join('')
}

function renderTeams() {
  const groups = [
    { id: report.selfTeam, name: 'Alpha' },
    { id: report.selfTeam === 0 ? 1 : 0, name: 'Bravo' }
  ]
  teamsEl.innerHTML = groups.map((g) => {
    const rows = report.players.filter((p) => p.team_id === g.id).sort((a, b) => b.damage - a.damage)
    const body = rows.map((p) => `
      <tr data-meta="${p.meta_id}" class="${p.relation === 0 ? 'self' : ''} ${p.alive ? '' : 'dead'} ${selectedMeta === p.meta_id ? 'active' : ''}">
        <td>${p.clan ? '[' + p.clan + '] ' : ''}${p.username}${p.is_bot ? '（电脑）' : ''}</td>
        <td>${p.ship}</td>
        <td>${fmtNum(p.damage)}</td>
        <td>${p.kills}</td>
        <td>${fmtNum(p.exp)}</td>
        <td>${p.alive ? '存活' : '沉没'}</td>
      </tr>`).join('')
    return `<div class="team"><h2>${g.name}</h2><table><thead><tr><th>玩家</th><th>战舰</th><th>伤害</th><th>击杀</th><th>经验</th><th>状态</th></tr></thead><tbody>${body}</tbody></table></div>`
  }).join('')
  teamsEl.querySelectorAll('tr[data-meta]').forEach((row) => {
    row.addEventListener('click', () => {
      selectedMeta = Number(row.dataset.meta)
      renderTeams()
      renderDetail()
      draw()
    })
  })
}

function renderDetail() {
  const p = playerByMeta(selectedMeta) || report.players.find((x) => x.relation === 0)
  if (!p) { detailEl.textContent = ''; return }
  detailEl.innerHTML = `<b>${p.clan ? '[' + p.clan + '] ' : ''}${p.username}</b> · ${p.ship}<br>
    升级件：${p.mods.join('、') || '无'}<br>
    消耗品：${p.cons.join('、') || '无'}<br>
    舰长技能：${p.skills.join('、') || '无'}`
}

const SHIP_ICON_FILES = {
  AirCarrier: './ship-type/AirCarrier-ShipType-image.png',
  Battleship: './ship-type/Battleship-ShipType-image.png',
  Cruiser: './ship-type/Cruiser-ShipType-image.png',
  Destroyer: './ship-type/Destroyer-ShipType-image.png',
  Submarine: './ship-type/Submarine-ShipType-image.png'
}
const shipIcons = {}
const tintedIcons = new Map()
for (const [type, url] of Object.entries(SHIP_ICON_FILES)) {
  const img = new Image()
  img.onload = () => { if (report) draw() }
  img.src = url
  shipIcons[type] = img
}

function tintedIcon(img, color) {
  const key = img.src + '|' + color
  const cached = tintedIcons.get(key)
  if (cached) return cached
  const c = document.createElement('canvas')
  c.width = img.naturalWidth || 27
  c.height = img.naturalHeight || 27
  const g = c.getContext('2d')
  g.drawImage(img, 0, 0)
  g.globalCompositeOperation = 'source-in'
  g.fillStyle = color
  g.fillRect(0, 0, c.width, c.height)
  tintedIcons.set(key, c)
  return c
}

function shipColor(e, p, friendly) {
  if (!e.is_alive) return '#9aa6b2'
  if (p && p.relation === 0) return '#ffd24a'
  return friendly ? '#3ddc84' : '#ff5d5d'
}


function mapPoint(nx, ny, w, h) {
  const spaceSize = (report && report.spaceSize) || 1600
  const worldSize = 5000
  const sx = worldSize / spaceSize
  const worldX = ((((1 - nx) + 1.5) * 512) / 2047 * worldSize - worldSize / 2) * sx
  const worldZ = (((ny + 1.5) * 512) / 2047 * worldSize - worldSize / 2) * sx
  return {
    x: (0.5 - worldX / worldSize) * w,
    y: (0.5 - worldZ / worldSize) * h
  }
}

function draw() {
  const w = canvas.width
  const h = canvas.height
  ctx.clearRect(0, 0, w, h)
  if (mapImg.src) ctx.drawImage(mapImg, 0, 0, w, h)
  else { ctx.fillStyle = '#16324f'; ctx.fillRect(0, 0, w, h) }
  if (!report || !report.minimap.frames.length) return
  const frame = report.minimap.frames[frameIndex]
  clockEl.textContent = fmtTime(frame.clock)
  const labels = []
  const iconSize = 28
  for (const e of frame.entities) {
    const p = playerByMeta(e.meta_id)
    const pos = mapPoint(e.x, e.y, w, h)
    const x = pos.x
    const y = pos.y
    const friendly = p ? p.team_id === report.selfTeam : e.team_id === report.selfTeam
    const color = shipColor(e, p, friendly)
    const icon = p && shipIcons[p.shipType]
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate((((e.heading || 0) - 90) * Math.PI) / 180)
    ctx.globalAlpha = e.is_alive ? 1 : 0.7
    if (icon && icon.complete && icon.naturalWidth) {
      ctx.drawImage(tintedIcon(icon, color), -iconSize / 2, -iconSize / 2, iconSize, iconSize)
    } else {
      ctx.beginPath()
      ctx.moveTo(0, -8)
      ctx.lineTo(6, 7)
      ctx.lineTo(-6, 7)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
    }
    if (selectedMeta === e.meta_id) {
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(0, 0, iconSize / 2 + 2, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
    if (p && p.ship) labels.push({ x, y, text: p.ship, color, alive: e.is_alive })
  }
  drawShots(frame.clock, w, h)
  ctx.save()
  ctx.font = 'bold 13px "Microsoft YaHei", sans-serif'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  for (const label of labels) {
    const textWidth = ctx.measureText(label.text).width
    let lx = label.x + iconSize / 2 + 4
    if (lx + textWidth > w - 4) lx = label.x - iconSize / 2 - 4 - textWidth
    lx = Math.max(4, Math.min(lx, w - 4 - textWidth))
    const ly = Math.max(10, Math.min(label.y, h - 10))
    ctx.globalAlpha = label.alive ? 1 : 0.7
    ctx.lineWidth = 3
    ctx.strokeStyle = 'rgba(0,0,0,0.85)'
    ctx.strokeText(label.text, lx, ly)
    ctx.fillStyle = label.color
    ctx.fillText(label.text, lx, ly)
  }
  ctx.restore()
  renderChat(frame.clock)
}

function drawShots(clock, w, h) {
  if (!report || !report.shots) return
  for (const s of report.shots) {
    const elapsed = clock - s.firedAt
    if (elapsed < 0 || elapsed > s.travel) continue
    const progress = Math.max(0, Math.min(1, elapsed / s.travel))
    const hx = s.ox + (s.tx - s.ox) * progress
    const hy = s.oy + (s.ty - s.oy) * progress
    const tail = Math.max(0, progress - 0.18)
    const tx = s.ox + (s.tx - s.ox) * tail
    const ty = s.oy + (s.ty - s.oy) * tail
    const owner = playerByMeta(s.owner)
    const friendly = owner ? owner.team_id === report.selfTeam : false
    ctx.beginPath()
    const tailPos = mapPoint(tx, ty, w, h)
    const headPos = mapPoint(hx, hy, w, h)
    ctx.moveTo(tailPos.x, tailPos.y)
    ctx.lineTo(headPos.x, headPos.y)
    ctx.strokeStyle = owner && owner.relation === 0 ? '#ffd24a' : (friendly ? '#7dffb2' : '#ff8a7a')
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(headPos.x, headPos.y, 2.4, 0, Math.PI * 2)
    ctx.fillStyle = ctx.strokeStyle
    ctx.fill()
  }
}

function channelName(channel) {
  if (channel === 'battle_team') return '队伍'
  if (channel === 'battle_common') return '全体'
  return channel || '聊天'
}

function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

function renderChat(clock) {
  const box = document.getElementById('chat')
  if (!box || !report) return
  const rows = report.chat || []
  box.innerHTML = rows.map((c) => {
    const future = c.clock > clock + 0.05
    const team = c.channel === 'battle_team' ? ' team' : ''
    return `<div class="chat-line${future ? ' future' : ''}${team}"><span class="time">${fmtTime(c.clock)}</span><span class="ch">${channelName(c.channel)}</span>${escapeHtml(c.username)}：${escapeHtml(c.message)}</div>`
  }).join('') || '<div class="chat-line">没有聊天记录</div>'
  const visible = [...box.querySelectorAll('.chat-line')].filter((el) => !el.classList.contains('future'))
  const last = visible[visible.length - 1]
  if (last) last.scrollIntoView({ block: 'nearest' })
}

function setFrame(i) {
  if (!report) return
  frameIndex = Math.max(0, Math.min(report.minimap.frames.length - 1, i))
  timeline.value = String(frameIndex)
  draw()
}

function stop() {
  playing = false
  playBtn.textContent = '播放'
  if (timer) clearInterval(timer)
  timer = null
}

function play() {
  if (!report || !report.minimap.frames.length) return
  playing = true
  playBtn.textContent = '暂停'
  timer = setInterval(() => {
    if (frameIndex >= report.minimap.frames.length - 1) { stop(); return }
    setFrame(frameIndex + 1)
  }, 200)
}

async function show(resultPromise) {
  stop()
  statusEl.textContent = '正在本地解析…'
  try {
    const result = await resultPromise
    if (!result || !result.ok) throw new Error((result && result.message) || '解析失败')
    report = result
    selectedMeta = (report.players.find((p) => p.relation === 0) || {}).meta_id || null
    statusEl.textContent = report.file
    renderSummary()
    renderTeams()
    renderDetail()
    timeline.max = String(Math.max(0, report.minimap.frames.length - 1))
    const ready = new Promise((resolve) => {
      mapImg.onload = resolve
      mapImg.onerror = resolve
    })
    mapImg.src = report.mapImage || ''
    if (report.mapImage) await ready
    setFrame(0)
  } catch (err) {
    statusEl.textContent = err && err.message ? err.message : String(err)
  }
}

document.getElementById('sample').addEventListener('click', () => show(window.wowsDesktop.analyzeSample()))
document.getElementById('pick').addEventListener('click', async () => {
  const file = await window.wowsDesktop.pickReplay()
  if (file) show(window.wowsDesktop.analyzeReplay(file))
})
playBtn.addEventListener('click', () => { if (playing) stop(); else play() })
timeline.addEventListener('input', () => { stop(); setFrame(Number(timeline.value)) })

show(window.wowsDesktop.analyzeSample())