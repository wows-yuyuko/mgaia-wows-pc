const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads')
const { data } = require('./runtime')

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

function versionOf(value) {
  const parts = String(value).replace(/\s/g, '').split(/[.,]/)
  if (![4, 5].includes(parts.length) || parts.some(p => !/^\d{1,10}$/.test(p))) {
    throw new Error('无法识别客户端版本')
  }
  return [...parts.slice(0, 3), parts.at(-1)].join('.')
}

function replayVersion(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const size = readAt(fd, 0, 12).readUInt32LE(8)
    if (size > 2097152) throw new Error('回放头过大')
    return versionOf(JSON.parse(readAt(fd, 12, size).toString()).clientVersionFromExe)
  } finally {
    fs.closeSync(fd)
  }
}

// 只读文件版本信息，不启动游戏。
function buildVersion(bin) {
  const fd = fs.openSync(path.join(bin, 'bin64', 'WorldOfWarships64.exe'), 'r')
  try {
    const size = fs.fstatSync(fd).size
    const tail = readAt(fd, Math.max(0, size - 2097152), Math.min(size, 2097152))
    const key = Buffer.from('ProductVersion\0', 'utf16le')
    const pos = tail.lastIndexOf(key)
    if (pos < 0) throw new Error('缺少客户端版本')
    const version = versionOf(tail.toString('utf16le', pos + key.length, pos + 120).replace(/^\0+/, '').split('\0')[0])
    if (version.split('.').at(-1) !== path.basename(bin)) throw new Error('构建号不一致')
    return version
  } finally {
    fs.closeSync(fd)
  }
}

function extractScripts(game, index, live) {
  const b = fs.readFileSync(index)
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
  const entries = {}
  let total = 0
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
      const name = parts.join('/')
      if (!/^scripts\/(?:(?:components|entities|spaces|user_data_objects)\.xml|entity_defs\/alias\.xml|(?:entity|component|space|user_data_object)_defs\/(?:interfaces\/)?[\w.-]+\.def)$/.test(name)) continue
      const size = b.readUInt32LE(row + 32)
      const raw = b.readUInt32LE(row + 40)
      const mode = b.readUInt32LE(row + 28)
      total += raw
      if (mode > 1 || size > 16777216 || !raw || total > 67108864) throw new Error('资源格式异常')
      const bytes = readAt(fd, offset(row + 16), size)
      const content = mode ? zlib.inflateRawSync(bytes, { maxOutputLength: raw }) : bytes
      const crc = crc32(content)
      if (content.length !== raw || crc !== b.readUInt32LE(row + 36)) throw new Error(name + ' 校验失败')
      const target = path.join(live, name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, { flag: 'wx' })
      entries[name] = crc
    }
  } finally {
    fs.closeSync(fd)
  }
  for (const name of ['entities.xml', 'components.xml', 'spaces.xml', 'user_data_objects.xml', 'entity_defs/Avatar.def']) {
    if (!Object.hasOwn(entries, 'scripts/' + name)) throw new Error('缺少 ' + name)
  }
  return entries
}

function dataName(version) {
  const parts = version.split('.')
  return 'data-' + [...parts.slice(0, 3), 0, parts[3]].join('.')
}

function snapshotLanguage(live) {
  const file = path.join(live, 'app', 'lang', 'lang.json')
  const table = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!table.inherit) return
  if (!/^data-[0-9.]+$/.test(table.inherit)) throw new Error('语言表引用无效')
  const parent = path.join(data, table.inherit, 'live', 'app', 'lang', 'lang.json')
  const inherited = JSON.parse(fs.readFileSync(parent, 'utf8'))
  if (inherited.inherit) throw new Error('语言表需要多层合并')
  table.zh_sg = { ...inherited.zh_sg, ...table.zh_sg }
  delete table.inherit
  fs.writeFileSync(file, JSON.stringify(table))
}

function archiveBuild(game, bin, archive) {
  const version = buildVersion(bin)
  const name = dataName(version)
  const target = path.join(archive, version)
  const manifest = path.join(target, 'manifest.json')
  if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, 'utf8'))

  fs.mkdirSync(archive, { recursive: true })
  const stage = fs.mkdtempSync(path.join(archive, '.import-'))
  try {
    const live = path.join(stage, name, 'live')
    const entries = extractScripts(game, path.join(bin, 'idx', 'system_data.idx'), live)
    const locale = path.join(bin, 'res', 'texts', 'zh_sg', 'LC_MESSAGES', 'global.mo')
    const chinese = fs.existsSync(locale)
    if (chinese) fs.copyFileSync(locale, path.join(live, 'global.mo'))
    const profile = path.join(data, name, 'live')
    const supported = fs.existsSync(path.join(profile, 'constants.json'))
    if (supported) {
      fs.copyFileSync(path.join(profile, 'constants.json'), path.join(live, 'constants.json'))
      fs.cpSync(path.join(profile, 'app'), path.join(live, 'app'), { recursive: true })
      snapshotLanguage(live)
    }
    const info = { version, chinese, entries, supported, savedAt: new Date().toISOString() }
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(info, null, 2))
    fs.renameSync(stage, target)
    return info
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

function scan(archive, extra) {
  const roots = new Set([process.env.WOWS_GAME_DIR, extra,
    'D:/games/World_of_Warships', 'C:/Games/World_of_Warships',
    'C:/Program Files (x86)/Steam/steamapps/common/World of Warships'
  ].filter(Boolean).map(dir => path.resolve(dir)))
  const results = []
  for (const game of roots) {
    const bin = path.join(game, 'bin')
    if (!fs.existsSync(bin)) continue
    for (const build of fs.readdirSync(bin).filter(n => /^\d+$/.test(n))) {
      const dir = path.join(bin, build)
      if (!fs.existsSync(path.join(dir, 'idx', 'system_data.idx'))) continue
      try {
        results.push(archiveBuild(game, dir, archive))
      } catch (error) {
        console.warn('游戏版本归档失败', build, error.message)
      }
    }
  }
  return results
}

const scans = new Map()
function refresh(archive, replay) {
  const extra = replay && path.basename(path.dirname(replay)).toLowerCase() === 'replays'
    ? path.dirname(path.dirname(replay)) : undefined
  const key = JSON.stringify([archive, extra])
  if (!scans.has(key)) {
    const task = new Promise((resolve, reject) => {
      const worker = new Worker(__filename, { workerData: { archive, extra } })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', code => {
        if (code) reject(new Error('游戏版本扫描中断'))
      })
    })
    scans.set(key, task.finally(() => scans.delete(key)))
  }
  return scans.get(key)
}

function selectData(files, archive) {
  const version = replayVersion(files[0])
  if (files.some(file => replayVersion(file) !== version)) throw new Error('合并回放需要相同的游戏构建号')
  const name = dataName(version)
  const dir = archive && path.join(archive, version)
  const saved = dir && fs.existsSync(path.join(dir, 'manifest.json'))
  const local = saved && fs.existsSync(path.join(dir, name, 'live', 'constants.json'))
  const base = local ? dir : data
  const live = path.join(base, name, 'live')
  if (!fs.existsSync(path.join(live, 'constants.json'))) {
    throw new Error(saved ? '已归档 ' + version + ' 的客户端数据，战报字段待验证，暂无法解析。'
      : '缺少回放 ' + version + ' 的解析数据，请检查游戏目录或对应版本数据包。')
  }
  return { base, live, version }
}

if (!isMainThread && workerData?.archive) parentPort.postMessage(scan(workerData.archive, workerData.extra))
module.exports = { refresh, selectData, versionOf }
