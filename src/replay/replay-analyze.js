const { spawn } = require('child_process')
const { randomUUID } = require('node:crypto')
const { scoreBattle } = require('./score')
const { loadLocal } = require('./cache')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')

const { root: ROOT, java: JAVA, jar: JAR, data: DATA } = require('./runtime')
const SAMPLE = path.join(ROOT, 'resources', 'samples', '20260730_013138_PASB720-Rhode-Island_56_AngelWings.wowsreplay')
const MAPS = path.join(ROOT, 'resources', 'maps', 'spaces_map')

const langCache = new Map()
const shipCache = new Map()

// Java 在简体中文 Windows 下可能向管道写 GBK；先完整收集，避免多字节字符被分块截断。
function parserMessage(buffer, code) {
  let log
  try {
    log = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    log = new TextDecoder('gb18030').decode(buffer)
  }
  const missing = log.match(/未找到匹配版本[^（(]*[（(]([0-9.,]+)[）)]/)
  if (missing) {
    const version = missing[1].replaceAll(',', '.')
    return '缺少回放 ' + version + ' 的解析数据。请安装对应版本的数据包，或使用包含该版本的桌面端。'
  }
  if (/Replay data too short|Unexpected end of file|EOFException|invalid replay header/i.test(log)) {
    return '回放文件不完整或格式无效，请选择录制完成的 .wowsreplay 文件。'
  }
  const lines = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const reason = lines.find(line => /^(错误[:：]|Error:|Caused by:|Exception in thread)/i.test(line))
    || lines.find(line => !/^at |^信息[:：]|^INFO[: ]/.test(line))
  return (reason || '本地解析失败，退出码 ' + code).slice(0, 420)
}

function runParser(replayPath, outFile, base) {
  return new Promise((resolve, reject) => {
    const args = Array.isArray(replayPath)
      ? ['-cp', [JAR, __dirname].join(path.delimiter),
          fs.existsSync(path.join(__dirname, 'LocalMerge.class')) ? 'LocalMerge' : path.join(__dirname, 'LocalMerge.java'),
          base, outFile, ...replayPath]
      : ['-jar', JAR, replayPath, '-b', base, '-o', outFile, '--minimap']
    args.unshift('-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8')
    const child = spawn(JAVA, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const chunks = []
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('解析超时'))
    }, 120000)
    child.stderr.on('data', chunk => chunks.push(chunk))
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && fs.existsSync(outFile)) resolve()
      else reject(new Error(parserMessage(Buffer.concat(chunks), code)))
    })
  })
}

const { refresh, selectData, versionOf } = require('./game-data')
const { loadCatalog, mergeShips } = require('./ship-catalog')

function loadLang(live) {
  if (langCache.has(live)) return langCache.get(live)
  const file = path.join(live, 'app', 'lang', 'lang.json')
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  const base = json.inherit && /^data-[0-9.]+$/.test(json.inherit) && path.basename(path.dirname(live)) !== json.inherit
    ? loadLang(path.join(DATA, json.inherit, 'live')) : null
  const table = base ? { ...base, ...json.zh_sg } : json.zh_sg || {}
  langCache.set(live, table)
  return table
}

function versionFromLive(live) {
  const parts = path.basename(path.dirname(live)).replace(/^data-/, '').split('.')
  return parts.length >= 5 ? [...parts.slice(0, 3), parts.at(-1)].join('.') : ''
}

function gameDirOf(replay) {
  return replay && path.basename(path.dirname(replay)).toLowerCase() === 'replays'
    ? path.dirname(path.dirname(replay)) : ''
}

function loadShips(live, options = {}) {
  const version = options.version || versionFromLive(live)
  const gameDir = options.gameDir || gameDirOf(options.replay)
  let catalog = null
  try {
    if (version) catalog = loadCatalog(version, options.archive, gameDir)
  } catch (err) {
    console.warn('舰船对照表补全失败', err.message)
  }
  const key = [live, version, options.archive || '', gameDir, catalog ? Object.keys(catalog).length : 0].join('|')
  if (shipCache.has(key)) return shipCache.get(key)
  const file = path.join(live, 'app', 'data', 'wowsinfo.json')
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  const ships = mergeShips(json.ships || {}, catalog)
  shipCache.set(key, ships)
  return ships
}

function translateIds(table, key) {
  if (!key) return ''
  return table[key] || key
}

function mapViewName(table, mapName) {
  if (!mapName) return ''
  const key = 'IDS_' + String(mapName).toUpperCase()
  const view = translateIds(table, key)
  return view === key ? mapName : view
}

function shipNames(ships, table, shipId) {
  const ship = ships[String(shipId)]
  if (!ship) return { cn: '', en: '', label: '未知战舰', tier: '', type: '' }
  const cn = ship.name && String(ship.name).startsWith('IDS_') ? (table[ship.name] || '') : (ship.name || '')
  const enKey = ship.name
  const en = ''
  const label = cn || en || '未知战舰'
  return { cn, en, label, tier: ship.tier || '', type: ship.type || '', index: ship.index || '', nameKey: enKey }
}

function decodeMinimap(value) {
  if (!value) return null
  if (typeof value === 'object') return value
  const buf = Buffer.from(value, 'base64')
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8'))
}

// 附加图层每 0.25 秒保存一次快照，避免让每一帧都携带重复的场景数据。
function sceneFrames(minimap, points) {
  const radii = new Map((points || []).map(p => [p.index, p.radius]))
  const snapshots = []
  for (const frame of minimap?.frames || []) {
    if (snapshots.length && frame !== minimap.frames.at(-1) && frame.clock - snapshots.at(-1).clock < 0.25) continue
    snapshots.push({
      clock: frame.clock,
      scores: frame.team_scores || [],
      timeLeft: frame.time_left,
      caps: (frame.capture_points || []).map(p => ({ ...p, radius: p.radius || radii.get(p.index) })),
      planes: (frame.planes || []).filter(p => p.is_active).map(p => ({
        x: p.x, z: p.z, team_id: p.team_id, count: p.num_planes, owner: p.owner_meta_id
      })),
      torpedoes: (frame.torpedoes || []).map(t => ({
        x: t.origin?.x, z: t.origin?.z, dx: t.direction?.x, dz: t.direction?.z,
        start: t.updated_at ?? t.launched_at, owner: t.owner_meta_id
      })),
      smoke: (frame.smoke_screens || []).map(s => ({ x: s.x, z: s.z, radius: s.radius })),
      fighters: frame.fighter_zones || [],
      buffs: frame.buff_zones || [],
      weather: frame.weather_zones || []
    })
  }
  return snapshots
}

function battleIncome(results) {
  const source = results?.privateDataList
  const data = Array.isArray(source) ? source[0] : source
  const base = data?.init_economics
  if (!base) return null
  const common = data.common_economics || {}
  const sub = data.subtotal_economics || {}
  const credits = base.credits || 0
  const exp = base.exp || 0
  const free = common.free_exp_factor ?? 0.1
  const premium = common.wows_premium_exp_factor || 1
  const repair = common.auto_repair_credits || 0
  const supply = common.auto_load_credits || 0
  const categories = [
    ['银币', 'credits', credits, Math.ceil(credits * (common.wows_premium_credits_factor || 1))],
    ['战舰经验', 'ship_exp', exp, Math.ceil(exp * premium)],
    ['舰长经验', 'crew_exp', exp, Math.ceil(exp * premium)],
    ['全局经验', 'free_exp', Math.ceil(exp * free), Math.ceil(exp * premium * free)]
  ]
  return {
    repair, supply,
    rows: categories.map(([name, key, normal, boosted]) => {
      const modifiers = Object.values(sub[key] || {}).flatMap(group => Array.isArray(group) ? group : [])
        .filter(item => Array.isArray(item) && item[2] && Number.isFinite(item[1]))
      const total = n => modifiers.reduce((sum, item) => sum + Math.ceil(n * item[1]), n)
      return { name, normal, boosted, normalTotal: total(normal), boostedTotal: total(boosted) }
    })
  }
}

function playerStats(info) {
  const types = {
    main_ap: '主炮 AP', main_he: '主炮 HE', main_cs: '主炮 SAP',
    atba_he: '副炮 HE', atba_ap: '副炮 AP', atba_cs: '副炮 SAP',
    atba_he_manual: '手动副炮 HE', atba_ap_manual: '手动副炮 AP', atba_cs_manual: '手动副炮 SAP',
    fire: '起火', flood: '进水', bomb: '炸弹', tbomb: '航空鱼雷',
    rocket: '火箭弹', tpd_normal: '鱼雷', tpd_deep: '深水鱼雷', tpd_alter: '特殊鱼雷',
    dbomb_direct: '深弹直击', dbomb_splash: '深弹溅射', ram: '撞击',
    skip: '跳弹炸弹', sea_mine: '水雷', missile: '导弹', adbomb: '空袭炸弹'
  }
  const breakdown = prefix => Object.entries(types)
    .map(([key, name]) => ({ name, value: Number(info[prefix + key]) || 0 }))
    .filter(item => item.value > 0).sort((a, b) => b.value - a.value)
  // 勋带和飞机统计可能平铺在 info，也可能在 info.ribbons / info.planesStats（Web 读后者）
  const rb = (...keys) => keys.reduce((n, k) => n || Number(info[k] ?? info.ribbons?.[k]) || 0, 0)
  const pl = key => Number(info[key] ?? info.planesStats?.[key]) || 0
  return {
    ribbons: {
      主炮命中: rb('RIBBON_MAIN_CALIBER'), 副炮命中: rb('RIBBON_SECONDARY_CALIBER'), 击中核心: rb('RIBBON_CITADEL'),
      鱼雷命中: rb('RIBBON_TORPEDO'), 火箭弹命中: rb('RIBBON_ROCKET'), 炸弹命中: rb('RIBBON_BOMB'),
      深弹命中: rb('RIBBON_DBOMB'), 声呐命中: rb('RIBBON_ACOUSTIC_HIT'),
      击沉: rb('RIBBON_FRAG'), 协助击沉: rb('RIBBON_ASSIST'),
      击落飞机: rb('RIBBON_PLANE'), 发现敌舰: rb('RIBBON_DETECTED'),
      起火: rb('RIBBON_BURN', 'RIBBON_FIRE'), 进水: rb('RIBBON_FLOOD'),
      占领: rb('RIBBON_BASE_CAPTURE', 'RIBBON_CAPTURE'), 协助占领: rb('RIBBON_BASE_CAPTURE_ASSIST'),
      防守: rb('RIBBON_BASE_DEFENSE', 'RIBBON_DEFENDED')
    },
    planesLostByType: {
      战斗机: pl('planes_lost_sfighters'), 攻击机: pl('planes_lost_fighters'), 轰炸机: pl('planes_lost_bombers'),
      鱼雷机: pl('planes_lost_tbombers'), 跳弹轰炸机: pl('planes_lost_skipbombers')
    },
    planesKilledByFighter: pl('planes_killed_by_sfighters'),
    salvos: ['main_ap', 'main_he', 'main_cs', 'tpd'].map(type => ({
      name: types[type] || '鱼雷', hits: info['hits_' + type] || 0, fired: info['shots_' + type] || 0
    })).filter(item => item.fired > 0),
    planesKilled: pl('planes_killed_by_ship'),
    planesLost: ['fighters', 'bombers', 'tbombers', 'skipbombers']
      .reduce((sum, kind) => sum + pl('planes_lost_' + kind), 0),
    spotting: info.scouting_damage,
    potential: ['agro_air', 'agro_art', 'agro_dbomb', 'agro_tpd'].reduce((n, key) => n + (info[key] || 0), 0),
    capture: info.capture_points,
    defense: info.dropped_capture_points,
    dealt: breakdown('damage_'),
    received: breakdown('received_damage_'),
    targets: Object.entries(info.interactions || {}).map(([id, detail]) => {
      const damage = Object.keys(types).reduce((sum, key) => sum + (Number(detail['damage_' + key]) || 0), 0)
      const byType = Object.entries(types)
        .map(([key, name]) => ({ key, name, value: Number(detail['damage_' + key]) || 0 }))
        .filter(item => item.value > 0).sort((a, b) => b.value - a.value)
      return {
        id, damage, byType,
        planes: detail.planes_killed || 0,
        planesByShip: Number(detail.planes_killed_by_ship) || 0,
        sunk: (detail.is_killed ?? detail.ship_killed) === 1
      }
    }).filter(t => t.damage > 0 || t.planes > 0).sort((a, b) => b.damage - a.damage)
  }
}

function compactFrames(minimap) {
  if (!minimap || !Array.isArray(minimap.frames)) return { frames: [] }
  const frames = minimap.frames
  const out = []
  for (const frame of frames) {
    const clock = Number(frame.clock) || 0
    out.push({
      clock,
      entities: (frame.entities || []).map((e) => ({
        meta_id: e.meta_id,
        x: e.x,
        y: e.y,
        heading: e.heading,
        team_id: e.team_id,
        visible: e.visible,
        is_alive: e.is_alive,
        health: e.health,
        max_health: e.max_health
      }))
    })
  }
  return { frames: out }
}

function publicInfo(results, accountId) {
  const ppi = results && results.playersPublicInfo
  if (!ppi) return null
  return ppi[String(accountId)] || ppi[accountId] || null
}


function fitAxis(pairs) {
  if (pairs.length < 2) return null
  const n = pairs.length
  let mx = 0
  let my = 0
  for (const [x, y] of pairs) { mx += x; my += y }
  mx /= n
  my /= n
  let num = 0
  let den = 0
  for (const [x, y] of pairs) {
    num += (x - mx) * (y - my)
    den += (x - mx) * (x - mx)
  }
  if (!den) return null
  const a = num / den
  return { a, b: my - a * mx }
}

function nearestShip(frames, owner, clock) {
  let best = null
  let bestDelta = Infinity
  for (const frame of frames) {
    const delta = Math.abs((Number(frame.clock) || 0) - clock)
    if (delta > bestDelta) {
      if ((Number(frame.clock) || 0) > clock + 2) break
      continue
    }
    const entity = (frame.entities || []).find((e) => e.meta_id === owner)
    if (entity && typeof entity.x === 'number') {
      bestDelta = delta
      best = entity
    }
  }
  return bestDelta <= 2 ? best : null
}

function buildShots(rawMinimap) {
  const frames = (rawMinimap && rawMinimap.frames) || []
  const events = (rawMinimap && rawMinimap.firing_events) || []
  const xPairs = []
  const yPairs = []
  for (const ev of events) {
    const shot = ev.shots && ev.shots[0]
    if (!shot || !shot.origin) continue
    const ship = nearestShip(frames, ev.owner_meta_id, Number(ev.clock) || 0)
    if (!ship) continue
    xPairs.push([shot.origin.x, ship.x])
    yPairs.push([shot.origin.z, ship.y])
  }
  const fx = fitAxis(xPairs) || { a: 1 / 1230, b: 0.5 }
  const fy = fitAxis(yPairs) || { a: 1 / 1230, b: 0.5 }
  const shots = []
  for (const ev of events) {
    const firedAt = Number(ev.fired_at || ev.clock) || 0
    for (const shot of ev.shots || []) {
      if (!shot.origin || !shot.target) continue
      const travel = shot.server_time_left > 0 ? shot.server_time_left : 3
      shots.push({
        owner: ev.owner_meta_id,
        firedAt,
        travel,
        ox: shot.origin.x * fx.a + fx.b,
        oy: shot.origin.z * fy.a + fy.b,
        tx: shot.target.x * fx.a + fx.b,
        ty: shot.target.z * fy.a + fy.b
      })
    }
  }
  return shots
}

function buildChat(events, players, table) {
  const byMeta = new Map((players || []).map((p) => [p.meta_id, p]))
  return (events || []).filter((e) => e.type === 'chat' || e.type === 'consumable').map((e) => {
    const data = e.data || {}
    const player = byMeta.get(data.meta_id)
    const used = e.type === 'consumable'
    const name = table[data.consumable_name] || data.consumable_icon || ('消耗品 #' + (data.consumable ?? '?'))
    return {
      clock: Number(e.clock) || 0,
      username: data.username || (player && player.username) || '',
      channel: used ? 'consumable' : data.channel || '',
      message: used ? '使用了' + name : data.message || '',
      team_id: player ? player.team_id : null,
      relation: player ? player.relation : null
    }
  }).sort((a, b) => a.clock - b.clock)
}

async function analyzeReplay(replayPath, cacheDir, archive) {
  const files = Array.isArray(replayPath) ? replayPath : [replayPath]
  if (!files.length || files.some(file => !file || !fs.existsSync(file))) throw new Error('请选择有效的回放文件')
  if (!fs.existsSync(JAVA)) throw new Error('找不到 Java：' + JAVA)
  if (!fs.existsSync(JAR)) throw new Error('找不到解析程序：' + JAR)
  const outFile = path.join(os.tmpdir(), `wows-replay-${randomUUID()}.json`)
  const started = Date.now()
  try {
    if (archive) await refresh(archive, files[0]).catch(err => console.warn('游戏数据扫描失败', err.message))
    const { base, live, version } = selectData(files, archive)
    const cached = await loadLocal(replayPath, outFile, { cache: cacheDir, jar: JAR, data: base },
      (input, output) => runParser(input, output, base))
    const data = JSON.parse(fs.readFileSync(outFile, 'utf8'))
    if (versionOf(data.version) !== version) throw new Error('解析结果与回放构建号不一致')
    const table = loadLang(live)
    const ships = loadShips(live, { archive, version, replay: files[0] })
    const rawMinimap = decodeMinimap(data.minimap)
    const minimap = compactFrames(rawMinimap)
    const shots = buildShots(rawMinimap)
    const self = (data.players || []).find((p) => p.relation === 0)
    const selfTeam = self ? self.team_id : 0

    const roster = data.players || []
    if (!roster.length || !minimap.frames.length) {
      throw new Error('回放没有可用的玩家或地图帧，请确认文件完整且游戏版本受支持。')
    }
    const players = roster.map((p) => {
      const info = publicInfo(data.battle_results, p.account_id) || {}
      const shipId = p.vehicle && p.vehicle.ship_id
      const ship = shipNames(ships, table, shipId)
      const mods = ((p.vehicle && p.vehicle.modernizations) || []).map((m) => translateIds(table, m && m.name)).filter(Boolean)
      const cons = ((p.vehicle && p.vehicle.consumables) || []).map((m) => translateIds(table, m && m.name)).filter(Boolean)
      const skills = ((p.vehicle && p.vehicle.commander_skills) || []).map((m) => translateIds(table, m && m.name)).filter(Boolean)
      const flags = ((p.vehicle && p.vehicle.exteriors) || []).filter((m) => m && m.type === 'Flags').map((m) => translateIds(table, m.name)).filter(Boolean)
      const clan = (p.initial_state && p.initial_state.clan) || info.clan_tag || ''
      return {
        meta_id: p.meta_id,
        account_id: p.account_id,
        username: (p.initial_state && p.initial_state.username) || p.username || '',
        clan,
        realm: (p.initial_state && p.initial_state.realm) || '',
        team_id: p.team_id,
        relation: p.relation,
        is_bot: !!p.is_bot,
        shipId: Number(shipId),
        ship: ship.label,
        tier: ship.tier,
        shipType: ship.type,
        maxHealth: p.initial_state?.max_health || 0,
        stats: playerStats(info),
        damage: info.damage || 0,
        kills: info.ships_killed || 0,
        exp: info.exp || 0,
        alive: info.is_alive !== false,
        mods,
        cons,
        skills,
        flags
      }
    })

    const winner = data.battle_results?.commonList?.winner_team_id ??
      (data.match_result === 'WIN' ? selfTeam : data.match_result === 'LOSS' ? 1 - selfTeam : null)
    scoreBattle(players, (data.played_duration || data.max_duration || 0) + (data.extra_duration || 0), winner)

    const mapFolder = data.map_name ? path.basename(String(data.map_name).replace(/\\/g, '/')) : ''
    const mapCandidates = []
    if (live && data.map_name) mapCandidates.push(path.join(live, String(data.map_name).replace(/\//g, path.sep), 'minimap.png'))
    if (mapFolder) {
      mapCandidates.push(path.join(MAPS, mapFolder, 'minimap.png'))
    }
    const mapFile = mapCandidates.find((file) => fs.existsSync(file)) || ''
    const mapImage = mapFile ? ('data:image/png;base64,' + fs.readFileSync(mapFile).toString('base64')) : ''

    return {
      ok: true,
      file: files[0],
      perspectives: files.length,
      cached,
      elapsedMs: Date.now() - started,
      version: data.version,
      mode: data.game_mode_name || data.game_type_name || '',
      mapName: data.map_name,
      mapViewName: mapViewName(table, data.map_name),
      mapImage,
      spaceSize: data.space_size || 1600,
      dateTime: data.date_time,
      gameType: data.game_type,
      matchGroup: data.match_group,
      gameMode: data.game_mode,
      finishType: data.finish_type,
      teamScores: data.team_scores || [],
      matchResult: data.match_result,
      duration: data.played_duration,
      selfTeam,
      teams: [
        { id: selfTeam, name: selfTeam === 0 ? 'Alpha' : 'Bravo' },
        { id: selfTeam === 0 ? 1 : 0, name: selfTeam === 0 ? 'Bravo' : 'Alpha' }
      ],
      players,
      minimap,
      shots,
      deaths: rawMinimap?.dead_ships || [],
      income: battleIncome(data.battle_results),
      scenes: sceneFrames(rawMinimap, data.capture_points),

      events: (data.game_events || []).filter(e => ['kill', 'consumable', 'voiceline'].includes(e.type))
        .map(e => e.type === 'consumable' ? { ...e, data: { ...e.data, label: table[e.data?.consumable_name] } } : e),
      hits: (rawMinimap?.shot_hits || []).map(h => ({
        clock: h.clock, owner: h.owner_meta_id, victim: h.victim_meta_id, type: h.hit_type
      })),
      chat: buildChat(data.game_events, players, table)
    }
  } finally {
    fs.promises.unlink(outFile).catch(() => {})
  }
}

module.exports = { analyzeReplay, SAMPLE, loadShips, loadLang, shipNames }