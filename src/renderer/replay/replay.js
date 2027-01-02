const statusEl = document.getElementById('status')
const summaryEl = document.getElementById('summary')
const teamsEl = document.getElementById('teams')
const detailEl = document.getElementById('detail')
const canvas = document.getElementById('map')
const ctx = canvas.getContext('2d')
const timeline = document.getElementById('timeline')
const clockEl = document.getElementById('clock')
const playBtn = document.getElementById('play')
const mapPane = document.querySelector('.map-pane')

let report = null
let frameIndex = 0
let playing = false
let timer = null
let selectedMeta = null
const activeSkills = new Map()
const deathAt = new Map()
const mapImg = new Image()

// ---------- 外层通知 -> 布局 ----------
// 外层壳在窗口变化 / 主题变化时，经主进程发来 local:host-layout。
// 本地页本身就盖在去掉左侧菜单后的内容区上，所以排版用本页视口的宽高
// （与本页 CSS 像素同一单位）；通知里的 width/height 是网站 CSS 像素，仅作参考。
const hostState = { last: null, count: 0 }
let layoutQueued = 0

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light'
}

function layoutColumns() {
  const width = document.documentElement.clientWidth
  const height = document.documentElement.clientHeight
  hostState.layout = { W: width, H: height, narrow: width < 900, cols: getComputedStyle(document.querySelector('main')).gridTemplateColumns }
  syncCanvasResolution()
}

function syncCanvasResolution() {
  const rect = canvas.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const px = Math.max(1, Math.round(rect.width * dpr))
  if (rect.width > 0 && (canvas.width !== px || canvas.height !== px)) {
    canvas.width = px
    canvas.height = px
    return true
  }
  return false
}

function relayout(reason) {
  layoutQueued = 0
  layoutColumns()
  if (report) draw()
  hostState.lastReason = reason || ''
}

function scheduleRelayout(reason) {
  if (layoutQueued) cancelAnimationFrame(layoutQueued)
  layoutQueued = requestAnimationFrame(() => relayout(reason))
}
replayDesktop.observeLayout((payload) => {
  hostState.last = payload || null
  hostState.count += 1
  if (payload && payload.theme) applyTheme(payload.theme)
  if (payload && payload.reason === 'hide') {
    stop()
    return
  }
  // 等 BrowserView 尺寸真正生效后再量本页画布
  scheduleRelayout(payload && payload.reason)
  setTimeout(() => scheduleRelayout(payload && payload.reason), 120)
})
// 兜底：本页自身尺寸变化时也重新布局
window.addEventListener('resize', () => scheduleRelayout('inner-resize'))
if (window.ResizeObserver) {
  new ResizeObserver(() => scheduleRelayout('pane-resize')).observe(mapPane)
}
window.__replayHostState = hostState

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

// 对局信息条（对齐 Web BattleInfoBar）：最终比分取最后一帧的 team_scores，我方在前。
function teamScoreOf(scores, teamId) {
  if (!Array.isArray(scores)) return null
  const hit = scores.find(s => s && typeof s === 'object' && (s.team_index ?? s.team_id ?? s.teamId ?? s.id) === teamId)
  if (hit) return Number.isFinite(hit.score) ? hit.score : null
  return Number.isFinite(scores[teamId]) ? scores[teamId] : null
}
function finalTeamScores() {
  const scores = report.teamScores?.length ? report.teamScores : report.scenes?.findLast(frame => frame.scores?.length)?.scores
  const ally = teamScoreOf(scores, report.selfTeam), enemy = teamScoreOf(scores, report.selfTeam === 0 ? 1 : 0)
  return ally == null || enemy == null ? null : fmtNum(ally) + ' : ' + fmtNum(enemy)
}
// "05.06.2026 23:29:08" -> "2026-06-05 23:29:08"
function fmtDateTime(raw) {
  const m = String(raw).match(/^(\d{2})\.(\d{2})\.(\d{4})\s+(.+)$/)
  return m ? m[3] + '-' + m[2] + '-' + m[1] + ' ' + m[4] : String(raw)
}
function renderSummary() {
  const self = report.players.find((p) => p.relation === 0)
  summaryEl.hidden = false
  const result = resultText(report.matchResult)
  const tone = result === '失败' ? 'loss' : result === '胜利' ? 'win' : ''
  const fields = [
    ['地图', report.mapViewName],
    ...(report.mode && !String(report.mode).startsWith('IDS_') ? [['模式', report.mode]] : []),
    ['本人', self ? playerLabel(self) : '—'],
    ['战舰', self ? self.ship : '—'],
    ['伤害', self ? fmtNum(self.damage) : '—'],
    ...(finalTeamScores() ? [['比分', finalTeamScores()]] : []),
    ['战斗时长', fmtTime(report.duration)],
    ...(report.dateTime ? [['时间', fmtDateTime(report.dateTime)]] : []),
    ['版本', report.version],
    ...(report.perspectives > 1 ? [['合并视角', report.perspectives]] : [])
  ]
  summaryEl.innerHTML = '<strong class="' + tone + '">' + escapeHtml(String(result)) + '</strong>' +
    fields.map(([key, value]) => '<span>' + key + '<b>' + escapeHtml(String(value ?? '—')) + '</b></span>').join('')
  // 回放含倒计时和结算前的附加帧，时间轴全长与战斗结算时长分别展示。
  document.getElementById('duration').textContent = '/ ' + fmtTime(report.minimap.frames.at(-1)?.clock ?? report.duration)
}

// 以整场可见的最大血量初始化，之后仅使用当前帧和过去的血量。
function buildTeamHealth(report) {
  const frames = report.minimap.frames
  const ships = new Map(report.players.map(p => [p.meta_id, {
    side: p.team_id === report.selfTeam ? 0 : 1,
    max: p.maxHealth || 0
  }]))
  for (const frame of frames) {
    for (const e of frame.entities) {
      const ship = ships.get(e.meta_id)
      if (ship && e.max_health > ship.max) ship.max = e.max_health
    }
  }
  const totals = [0, 0]
  for (const ship of ships.values()) {
    ship.hp = ship.max
    totals[ship.side] += ship.max
  }
  const current = totals.slice()
  const values = [new Float64Array(frames.length), new Float64Array(frames.length)]
  const deaths = new Map((report.deaths || []).map(d => [d.victim_meta_id, d.clock]))
  function setHp(ship, hp) {
    current[ship.side] += hp - ship.hp
    ship.hp = hp
  }
  frames.forEach((frame, index) => {
    for (const e of frame.entities) {
      const ship = ships.get(e.meta_id)
      if (!ship || !Number.isFinite(e.health) || e.health < 0) continue
      setHp(ship, Math.min(ship.max, e.health))
    }
    // 离开视野也可能收到沉船通知，不能只依赖地图上的实体。
    for (const [id, clock] of deaths) {
      if (clock <= frame.clock && ships.has(id)) setHp(ships.get(id), 0)
    }
    values[0][index] = Math.max(0, Math.round(current[0]))
    values[1][index] = Math.max(0, Math.round(current[1]))
  })
  return { totals, values }
}

let teamHealth = null
const hpRows = document.querySelectorAll('.team-hp')

function updateTeamHealth(index) {
  hpRows.forEach((row, side) => {
    const hp = teamHealth.values[side][index]
    const max = teamHealth.totals[side]
    if (row.dataset.hp === String(hp)) return
    row.dataset.hp = String(hp)
    row.querySelector('b').textContent = max ? fmtNum(hp) + ' / ' + fmtNum(max) : '—'
    row.querySelector('i').style.width = (max ? hp / max * 100 : 0) + '%'
  })
}

function renderTeams() {
  const groups = [
    { id: report.selfTeam, name: '我方' },
    { id: report.selfTeam === 0 ? 1 : 0, name: '敌方' }
  ]
  teamsEl.innerHTML = groups.map((g) => {
    const rows = report.players.filter((p) => p.team_id === g.id).sort((a, b) => sortValue(b) - sortValue(a))
    const body = rows.map((p) => `
      <tr data-meta="${p.meta_id}" class="${p.relation === 0 ? 'self' : ''} ${p.alive ? '' : 'dead'} ${selectedMeta === p.meta_id ? 'active' : ''}">
        <td><span class="record-name">${!anonymous.checked && p.clan ? '[' + escapeHtml(p.clan) + '] ' : ''}${escapeHtml(playerLabel(p))}${p.is_bot ? '（电脑）' : ''}</span><span class="record-pr"></span></td>
        <td>${escapeHtml(p.ship)}</td>
        <td>${fmtNum(sortValue(p))}</td>
        <td>${p.kills}</td>
        <td>${fmtNum(p.exp)}</td>
        <td>${p.alive ? '存活' : '沉没'}</td>
      </tr>`).join('')
    return `<div class="team"><h3>${g.name}<small>${rows.length} 艘</small></h3><table><thead><tr><th>玩家</th><th>战舰</th><th title="战斗结束后的结算数据">${sortSelect.selectedOptions[0].textContent.replace(" ↓", "")}</th><th>击杀</th><th>经验</th><th>状态</th></tr></thead><tbody>${body}</tbody></table></div>`
  }).join('')
  teamsEl.querySelectorAll('tr[data-meta]').forEach((row) => {
    paintRecord(row, playerByMeta(Number(row.dataset.meta)))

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
  detailEl.innerHTML = `<b>${!anonymous.checked && p.clan ? '[' + escapeHtml(p.clan) + '] ' : ''}${escapeHtml(playerLabel(p))}</b> · ${escapeHtml(p.ship)}
    <button type="button" class="query-record">打开网页战绩</button><br>
    <div class="record-detail"></div>
    升级件：${escapeHtml(p.mods.join('、')) || '无'}<br>
    消耗品：${escapeHtml(p.cons.join('、')) || '无'}<br>
    信号旗：${escapeHtml((p.flags || []).join('、')) || '无'}<br>
    舰长技能：${escapeHtml(p.skills.join('、') || '无')}<br>${renderStats(p)}${targetDetails(p)}`
  paintRecordDetail(p)
}

const RECORD_SERVERS = ['cn', 'asia', 'eu', 'na', 'ru']
function realmToServer(realm) {
  const code = String(realm || '').trim().toLowerCase()
  return RECORD_SERVERS.includes(code) ? code : ''
}
function replayServer() {
  const self = report && report.players.find(p => p.relation === 0)
  const fromSelf = realmToServer(self && self.realm)
  if (fromSelf) return fromSelf
  for (const p of (report && report.players) || []) {
    const server = realmToServer(p.realm)
    if (server) return server
  }
  return ''
}
async function querySelectedRecord() {
  const p = playerByMeta(selectedMeta) || (report && report.players.find(x => x.relation === 0))
  if (!p) return
  if (p.is_bot) {
    statusEl.textContent = '机器人没有战绩，无法查询'
    return
  }
  const accountId = Number(p.account_id)
  if (!Number.isInteger(accountId) || accountId <= 0) {
    statusEl.textContent = '该玩家没有可查询的账号 ID'
    return
  }
  const server = replayServer()
  if (!server) {
    statusEl.textContent = '无法确定该回放的服务器，暂时无法跳转战绩查询'
    return
  }
  try {
    await replayDesktop.openRecord({ accountId, server })
  } catch (err) {
    statusEl.textContent = err.message || '无法打开战绩查询'
  }
}
detailEl.addEventListener('click', event => {
  if (event.target.closest('.query-record')) querySelectedRecord()
})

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

function shipSunk(metaId, clock) {
  const at = deathAt.get(Number(metaId))
  return at !== undefined && clock >= at
}

function shipColor(e, p, friendly, sunk) {
  if (sunk) return '#9aa6b2'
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
  syncCanvasResolution()
  const w = canvas.width
  const h = canvas.height
  // 图标和文字随画布分辨率缩放，保持和原来 720 画布时相近的视觉比例
  const k = w / 720
  ctx.clearRect(0, 0, w, h)
  if (mapImg.src && mapImg.complete && mapImg.naturalWidth) ctx.drawImage(mapImg, 0, 0, w, h)
  else { ctx.fillStyle = '#16324f'; ctx.fillRect(0, 0, w, h) }
  if (!report || !report.minimap.frames.length) return
  const frame = report.minimap.frames[frameIndex]
  clockEl.textContent = fmtTime(frame.clock)
  updateTeamHealth(frameIndex)
  drawScene(frame, w, h, k)
  const labels = []
  const iconSize = 28 * k * layerRatio('icon')
  for (const e of frame.entities) {
    const sunk = shipSunk(e.meta_id, frame.clock)
    const lostVision = !sunk && e.visible === false
    if ((!layerFlags.sunk && sunk) || (!layerFlags.hidden && lostVision)) continue
    const p = playerByMeta(e.meta_id)
    const pos = mapPoint(e.x, e.y, w, h)
    const x = pos.x
    const y = pos.y
    const friendly = p ? p.team_id === report.selfTeam : e.team_id === report.selfTeam
    const color = shipColor(e, p, friendly, sunk)
    const icon = p && shipIcons[p.shipType]
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate((((e.heading || 0) - 90) * Math.PI) / 180)
    ctx.globalAlpha = sunk ? 0.7 : lostVision ? 0.55 : 1
    if (icon && icon.complete && icon.naturalWidth) {
      ctx.drawImage(tintedIcon(icon, color), -iconSize / 2, -iconSize / 2, iconSize, iconSize)
    } else {
      ctx.beginPath()
      ctx.moveTo(0, -8 * k)
      ctx.lineTo(6 * k, 7 * k)
      ctx.lineTo(-6 * k, 7 * k)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
    }
    if (selectedMeta === e.meta_id) {
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2 * k
      ctx.beginPath()
      ctx.arc(0, 0, iconSize / 2 + 2 * k, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
    if (p) {
      const text = [layerFlags.ships && p.ship, layerFlags.users && playerLabel(p)].filter(Boolean)
      if (layerFlags.skills) {
        for (const event of activeSkills.get(e.meta_id) || []) {
          if (event.clock > frame.clock) break
          if (frame.clock < event.until) text.push(event.name)
        }
      }
      if (text.length) labels.push({ x, y, text: text.join(' · '), color, alive: !sunk })
    }
  }
  if (layerFlags.shots) drawShots(frame.clock, w, h, k)
  ctx.save()
  ctx.font = `bold ${Math.max(10, 13 * k * layerRatio('font'))}px "Microsoft YaHei", sans-serif`
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  for (const label of labels) {
    const textWidth = ctx.measureText(label.text).width
    let lx = label.x + iconSize / 2 + 4 * k
    if (lx + textWidth > w - 4 * k) lx = label.x - iconSize / 2 - 4 * k - textWidth
    lx = Math.max(4 * k, Math.min(lx, w - 4 * k - textWidth))
    const ly = Math.max(10 * k, Math.min(label.y, h - 10 * k))
    ctx.globalAlpha = label.alive ? 1 : 0.7
    ctx.lineWidth = 3 * k
    ctx.strokeStyle = 'rgba(0,0,0,0.85)'
    ctx.strokeText(label.text, lx, ly)
    ctx.fillStyle = label.color
    ctx.fillText(label.text, lx, ly)
  }
  ctx.restore()
  if (!statsDialog.open) renderChat(frame.clock)
}

let maxTravel = 0
function drawShots(clock, w, h, k) {
  if (!report || !report.shots) return
  // 从仍有可能在空中的最早一发开始，降低 16 倍回放的每帧开销。
  const shots = report.shots
  let start = 0
  let end = shots.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (shots[mid].firedAt < clock - maxTravel) start = mid + 1
    else end = mid
  }
  for (let i = start; i < shots.length; i++) {
    const s = shots[i]
    if (s.firedAt > clock) break
    const elapsed = clock - s.firedAt
    if (elapsed < 0 || elapsed > s.travel) continue
    const progress = Math.max(0, Math.min(1, elapsed / s.travel))
    const hx = s.ox + (s.tx - s.ox) * progress
    const hy = s.oy + (s.ty - s.oy) * progress
    const tail = Math.max(0, progress - layerRatio('trail'))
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
    ctx.lineWidth = 1.5 * k
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(headPos.x, headPos.y, 2.4 * k, 0, Math.PI * 2)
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

let lastEventIndex = -2
function renderChat(clock) {
  const box = document.getElementById('chat')
  if (!box || !report) return
  const rows = filteredRows
  if (lastEventIndex === -2) {
    box.innerHTML = rows.map((c) => {
      const used = c.channel === 'consumable'
      const style = ['kill', 'hit', 'voice'].includes(c.channel) ? ' ' + c.channel : used ? ' consumable' : c.channel === 'battle_team' ? ' team' : ''
      const label = eventLabels[c.channel] || channelName(c.channel)
      return `<button type="button" data-clock="${Number(c.clock)}" class="chat-line future${style}"><span class="time">${fmtTime(c.clock)}</span><span class="ch">${escapeHtml(label)}</span><b>${escapeHtml(c.username)}</b>：${escapeHtml(c.message)}</button>`
    }).join('') || '<div class="chat-line">没有战斗记录</div>'
    lastEventIndex = -1
    box.scrollTop = 0
  }
  const previous = lastEventIndex
  while (lastEventIndex >= 0 && rows[lastEventIndex].clock > clock + 0.05) {
    box.children[lastEventIndex--].classList.add('future')
  }
  while (lastEventIndex + 1 < rows.length && rows[lastEventIndex + 1].clock <= clock + 0.05) {
    box.children[++lastEventIndex].classList.remove('future')
  }
  if (previous !== lastEventIndex) {
    if (lastEventIndex < 0) box.scrollTop = 0
    else {
      const line = box.children[lastEventIndex]
      const bottom = line.offsetTop + line.offsetHeight
      if (bottom > box.scrollTop + box.clientHeight || line.offsetTop < box.scrollTop) {
        box.scrollTop = bottom - box.clientHeight
      }
    }
  }
}

function setFrame(i) {
  if (!report) return
  frameIndex = Math.max(0, Math.min(report.minimap.frames.length - 1, i))
  timeline.value = String(frameIndex)
  timeline.style.setProperty('--played', (frameIndex / Math.max(1, Number(timeline.max)) * 100) + '%')
  draw()
}

function stop() {
  playing = false
  playBtn.textContent = '播放'
  if (timer !== null) cancelAnimationFrame(timer)
  timer = null
}

const rateSelect = document.getElementById('playback-rate')
// 倍速档位：1 / 4 / 7 对齐 Web PlaybackControls.vue（默认 4），16 倍保留给看整局。单位都是游戏秒 / 真实秒。
const PLAYBACK_RATES = [1, 4, 7, 16]
const DEFAULT_PLAYBACK_RATE = 4
let playbackRate = DEFAULT_PLAYBACK_RATE
let anchorTime = 0
let anchorClock = 0

function playbackClock(now) {
  return anchorClock + (now - anchorTime) * playbackRate / 1000
}

function setPlaybackRate(rate) {
  const value = Number(rate)
  const next = PLAYBACK_RATES.includes(value) ? value : DEFAULT_PLAYBACK_RATE
  playbackRate = next
  rateSelect.value = String(next)
  if (!playing || !report || !report.minimap.frames.length) return
  anchorClock = report.minimap.frames[frameIndex].clock
  anchorTime = performance.now()
}

function tick() {
  const frames = report.minimap.frames
  const target = playbackClock(performance.now())
  // 定位到目标时刻之前的最后一帧，跳过无需绘制的中间帧。
  let low = frameIndex
  let high = frames.length
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if (frames[mid].clock <= target) low = mid
    else high = mid
  }
  if (low !== frameIndex) setFrame(low)
  if (low === frames.length - 1) stop()
  else timer = requestAnimationFrame(tick)
}

function play() {
  if (!report || !report.minimap.frames.length || playing) return
  const frames = report.minimap.frames
  if (frameIndex === frames.length - 1) setFrame(0)
  anchorClock = frames[frameIndex].clock
  anchorTime = performance.now()
  playing = true
  playBtn.textContent = '暂停'
  timer = requestAnimationFrame(tick)
}

const parseState = document.getElementById('parse-state')
const parseMessage = document.getElementById('parse-message')
const mainArea = document.querySelector('main')

function showParseFailure(message) {
  stop()
  report = null
  teamHealth = null
  selectedMeta = null
  activeSkills.clear()
  deathAt.clear()
  battleRows = []
  filteredRows = []
  summaryEl.hidden = true
  teamsEl.replaceChildren()
  detailEl.replaceChildren()
  document.getElementById('chat').replaceChildren()
  timeline.value = timeline.max = '0'
  mapPane.classList.remove('expanded')
  document.getElementById('expand').textContent = '放大地图'
  mainArea.hidden = true
  parseMessage.textContent = message
  parseState.hidden = false
  statusEl.dataset.state = 'error'
  statusEl.textContent = '本地解析失败'
  statusEl.title = message
}

let latestRequest = 0
async function show(resultPromise, file = '', queryRecords = true) {
  const requestId = ++latestRequest
  replayDesktop.replayStats({requestId,players:[]}).catch(()=>{})
  stop()
  parseState.hidden = true
  mainArea.inert = true
  statusEl.dataset.state = 'loading'
  statusEl.title = ''
  const basename = !anonymous.checked && file ? String(Array.isArray(file) ? file[0] : file).split(/[\\/]/).pop() : ''
  statusEl.textContent = basename ? '正在本地解析 · ' + basename : '正在本地解析…'
  try {
    const result = await resultPromise
    if (requestId !== latestRequest) return
    if (!result || !result.ok) throw new Error((result && result.message) || '解析失败')
    stop()
    frameIndex = 0
    report = result
    if (queryRecords) loadRecords(result,requestId)
    else recordStatus = ''
    mainArea.hidden = false
    statusEl.dataset.state = 'ready'
    report.shots ??= []
    report.shots.sort((a, b) => a.firedAt - b.firedAt)
    maxTravel = report.shots.reduce((time, shot) => Math.max(time, shot.travel || 0), 0)
    activeSkills.clear()
    deathAt.clear()
    for (const death of report.deaths || []) deathAt.set(Number(death.victim_meta_id), death.clock)
    for (const event of report.events || []) {
      if (event.type !== 'consumable' || !event.data?.duration) continue
      const id = event.data.meta_id
      if (!activeSkills.has(id)) activeSkills.set(id, [])
      activeSkills.get(id).push({ clock: event.clock, until: event.clock + event.data.duration,
        name: event.data.label || event.data.consumable_icon || '消耗品' })
    }
    renderRecent()
    teamHealth = buildTeamHealth(report)
    hpRows.forEach(row => delete row.dataset.hp)
    battleRows = collectEvents()
    filterEvents()
    selectedMeta = (report.players.find((p) => p.relation === 0) || {}).meta_id || null
    statusEl.title = anonymous.checked ? '' : report.file
    statusEl.textContent = anonymous.checked ? '本地回放' : report.file.split(/[\\/]/).pop() + (report.cached ? '  ·  本地缓存 ' : '  ·  解析耗时 ') + (report.elapsedMs / 1000).toFixed(1) + ' 秒'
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
    if (requestId !== latestRequest) return
    layoutColumns()
    setFrame(0)
  } catch (err) {
    if (requestId !== latestRequest) return
    showParseFailure(err?.message || String(err))
    if (basename) statusEl.textContent = '本地解析失败 · ' + basename
  } finally {
    if (requestId === latestRequest) mainArea.inert = false
  }
}
document.getElementById('retry-pick').onclick = () => document.getElementById('pick').click()
document.getElementById('merge').onclick = () => localAction(() => replayDesktop.pick(show, true))
document.getElementById('sample').addEventListener('click', () => show(replayDesktop.sample(), '', false))
document.getElementById('pick').addEventListener('click', () => localAction(() => replayDesktop.pick(show)))
playBtn.addEventListener('click', () => { if (playing) stop(); else play() })
rateSelect.addEventListener('change', () => setPlaybackRate(rateSelect.value))
timeline.addEventListener('input', () => { stop(); setFrame(Number(timeline.value)) })
// 播放控制：重新开始、全屏（对照 Web PlaybackControls.vue）
const restartBtn = document.getElementById('restart')
const fullscreenBtn = document.getElementById('map-fullscreen')
const mapStage = document.querySelector('.map-stage')
restartBtn.addEventListener('click', () => { if (!report) return; const wasPlaying = playing; stop(); setFrame(0); if (wasPlaying) play() })
fullscreenBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  else if (mapStage?.requestFullscreen) mapStage.requestFullscreen().catch(() => {})
})
document.addEventListener('fullscreenchange', () => {
  fullscreenBtn.textContent = document.fullscreenElement ? '退出全屏' : '全屏'
  layoutColumns()
})


layoutColumns()
show(replayDesktop.sample(), '', false)
