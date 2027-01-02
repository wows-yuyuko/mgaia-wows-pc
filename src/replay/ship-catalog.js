const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { decode } = require('./pickle')

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
  return ~crc >>> 0
}

function readAt(fd, offset, size) {
  const bytes = Buffer.alloc(size)
  if (fs.readSync(fd, bytes, 0, size, offset) !== size) throw new Error('文件不完整')
  return bytes
}

function gameRoots(extra) {
  return [...new Set([extra, process.env.WOWS_GAME_DIR, 'D:/games/World_of_Warships',
    'C:/Games/World_of_Warships', 'C:/Program Files (x86)/Steam/steamapps/common/World of Warships']
    .filter(Boolean).map(dir => path.resolve(dir)))]
}

function versionParts(version) {
  return String(version).split('.')
}

function findGameParams(version, extra) {
  const build = versionParts(version).at(-1)
  for (const game of gameRoots(extra)) {
    const index = path.join(game, 'bin', build, 'idx', 'system_data.idx')
    if (fs.existsSync(index)) return { game, index }
  }
  return null
}

function extractGameParams(game, indexPath) {
  const b = fs.readFileSync(indexPath)
  if (b.subarray(0, 8).toString('hex') !== '4953465000000002' || b.readUInt32LE(24) !== 1) {
    throw new Error('不支持的资源索引格式')
  }
  const offset = i => Number(b.readBigUInt64LE(i))
  const names = new Map()
  const files = 16 + offset(40)
  const volume = 16 + offset(48)
  const pkg = b.toString('utf8', volume + 24).split('\0')[0]
  if (!/^system_data_\d+\.pkg$/.test(pkg)) throw new Error('资源包名称异常')
  for (let i = 0; i < b.readUInt32LE(16); i++) {
    const row = 16 + offset(32) + i * 32
    const start = row + offset(row + 8)
    const end = b.indexOf(0, start)
    if (end < start) throw new Error('资源索引损坏')
    names.set(b.readBigUInt64LE(row + 16), {
      name: b.toString('utf8', start, end), parent: b.readBigUInt64LE(row + 24)
    })
  }
  const fd = fs.openSync(path.join(game, 'res_packages', pkg), 'r')
  try {
    for (let i = 0; i < b.readUInt32LE(20); i++) {
      const row = files + i * 48
      let item = names.get(b.readBigUInt64LE(row))
      const parts = []
      while (item) {
        if (parts.length > 32) throw new Error('资源路径异常')
        parts.unshift(item.name)
        item = names.get(item.parent)
      }
      if (parts.join('/') !== 'content/GameParams.data') continue
      const size = b.readUInt32LE(row + 32)
      const raw = b.readUInt32LE(row + 40)
      const mode = b.readUInt32LE(row + 28)
      if (mode > 1 || size > 67108864 || !raw || raw > 67108864) throw new Error('GameParams 格式异常')
      const bytes = readAt(fd, offset(row + 16), size)
      const content = mode ? zlib.inflateRawSync(bytes, { maxOutputLength: raw }) : bytes
      if (content.length !== raw || crc32(content) !== b.readUInt32LE(row + 36)) {
        throw new Error('GameParams 校验失败')
      }
      return content
    }
  } finally {
    fs.closeSync(fd)
  }
  throw new Error('缺少 GameParams.data')
}

function inflateGameParams(raw) {
  const reversed = Buffer.alloc(raw.length)
  for (let i = 0; i < raw.length; i++) reversed[i] = raw[raw.length - 1 - i]
  return zlib.inflateSync(reversed)
}

function asMap(value) {
  if (value instanceof Map) return value
  if (value && value.__gp && value.fields instanceof Map) return value.fields
  return null
}

function field(map, key) {
  return map && map.has(key) ? map.get(key) : undefined
}

function asId(value) {
  if (typeof value === 'bigint') value = Number(value)
  if (!Number.isFinite(value)) return 0
  return value >>> 0
}

function collectShips(root) {
  let dict = asMap(root)
  if (!dict) throw new Error('GameParams 根节点不是 dict')
  if (dict.has('')) {
    dict = asMap(dict.get(''))
    if (!dict) throw new Error('GameParams 基础字典无效')
  }
  const ships = {}
  for (const [key, raw] of dict) {
    const map = asMap(raw)
    if (!map) continue
    const typeinfo = asMap(field(map, 'typeinfo'))
    if (!typeinfo || field(typeinfo, 'type') !== 'Ship') continue
    const id = asId(field(map, 'id'))
    const index = field(map, 'index') || key
    if (!id || typeof index !== 'string' || !index) continue
    const species = field(typeinfo, 'species')
    const level = field(map, 'level')
    const ship = { id, index, name: 'IDS_' + index }
    if (typeof species === 'string' && species) ship.type = species
    if (Number.isFinite(level) && level > 0) ship.tier = level
    ships[String(id)] = ship
  }
  return ships
}

function catalogPath(archive, version) {
  return archive && version ? path.join(archive, version, 'ships-catalog.json') : ''
}

function readCache(file, stamp) {
  if (!file || !fs.existsSync(file)) return null
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (saved && saved.stamp === stamp && saved.ships && typeof saved.ships === 'object') return saved.ships
  } catch {}
  return null
}

function writeCache(file, stamp, ships) {
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const stage = file + '.tmp'
  fs.writeFileSync(stage, JSON.stringify({ stamp, ships }))
  fs.renameSync(stage, file)
}

function loadCatalog(version, archive, extra) {
  const found = findGameParams(version, extra)
  if (!found) return null
  const raw = extractGameParams(found.game, found.index)
  const stamp = raw.length + ':' + crc32(raw)
  const file = catalogPath(archive, version)
  const cached = readCache(file, stamp)
  if (cached) return cached
  const ships = collectShips(decode(inflateGameParams(raw)))
  writeCache(file, stamp, ships)
  return ships
}

function mergeShips(base, extra) {
  if (!extra) return base
  const ships = { ...base }
  for (const [id, ship] of Object.entries(extra)) {
    const existing = ships[id]
    if (!existing) ships[id] = ship
    else if (!existing.tier || !existing.type || !existing.index) {
      ships[id] = {
        ...existing,
        tier: existing.tier || ship.tier,
        type: existing.type || ship.type,
        index: existing.index || ship.index
      }
    }
  }
  return ships
}

module.exports = { loadCatalog, mergeShips, findGameParams, extractGameParams, collectShips, inflateGameParams }
