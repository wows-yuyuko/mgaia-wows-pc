// 只缓存解析器输出。语言表、页面统计与图层每次从当前桌面端生成。
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { createGzip, createGunzip } = require('node:zlib')

const limit = 512 * 1024 * 1024
const cacheName = /^[a-f0-9]{64}\.json\.gz$/

function keyFor(file, jar, base) {
  const hash = createHash('sha256')
  for (const name of [file, jar]) {
    const stat = fs.statSync(name)
    hash.update(JSON.stringify([name, stat.size, stat.mtimeMs]))
  }
  hash.update(JSON.stringify([base, fs.readdirSync(base).sort()]))
  return hash.digest('hex') + '.json.gz'
}

async function prune(dir, clear = false) {
  const files = []
  for (const name of await fs.promises.readdir(dir)) {
    if (!cacheName.test(name)) continue
    const file = path.join(dir, name)
    const stat = await fs.promises.stat(file).catch(() => null)
    if (stat) files.push({ file, size: stat.size, time: stat.mtimeMs })
  }
  let size = 0
  for (const item of files.sort((a, b) => b.time - a.time)) {
    size += item.size
    if (clear || size > limit) await fs.promises.unlink(item.file).catch(() => {})
  }
}

async function loadLocal(file, output, env, parse) {
  if (!env.cache || Array.isArray(file)) {
    await parse(file, output)
    return false
  }
  let cache
  try {
    await fs.promises.mkdir(env.cache, { recursive: true })
    cache = path.join(env.cache, keyFor(file, env.jar, env.data))
    if (fs.existsSync(cache)) {
      await pipeline(fs.createReadStream(cache), createGunzip(), fs.createWriteStream(output))
      return true
    }
  } catch (err) {
    await fs.promises.rm(output, { force: true })
    if (cache) await fs.promises.unlink(cache).catch(() => {})
    else console.warn('无法使用回放缓存', err.message)
  }
  await parse(file, output)
  if (cache) {
    const temp = cache + '.' + randomUUID()
    try {
      await pipeline(fs.createReadStream(output), createGzip({ level: 1 }), fs.createWriteStream(temp))
      await fs.promises.rename(temp, cache)
      await prune(env.cache)
    } catch (err) {
      await fs.promises.unlink(temp).catch(() => {})
      console.warn('无法保存回放缓存', err.message)
    }
  }
  return false
}

module.exports = { loadLocal, prune }
