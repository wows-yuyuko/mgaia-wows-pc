const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const { java, jar, data } = require('../replay/runtime')
const { versionOf } = require('../replay/game-data')
const { loadLang, loadShips, shipNames } = require('../replay/replay-analyze')
const { regions } = require('./stats')
const dir = path.join(__dirname,'../replay')
const names = new Map()
function dataset(meta, archive) {
  const version = versionOf(meta.clientVersionFromExe)
  const parts = version.split('.')
  const folder = 'data-' + [...parts.slice(0,3),0,parts[3]].join('.')
  for (const base of [path.join(archive,version),data]) {
    const live = path.join(base,folder,'live')
    if (fs.existsSync(path.join(live,'constants.json'))) return {base,live,version}
  }
  throw new Error('此客户端构建尚无已验证的解析表：'+version)
}
function shipDetails(live,id,options) {
  const key = [live, options && options.archive, options && options.gameDir, options && options.version].join('|')
  if (!names.has(key)) names.set(key,[loadShips(live, options),loadLang(live)])
  const ship = shipNames(...names.get(key),id)
  return { shipName:ship.cn||ship.index||String(id), shipType:ship.type, tier:ship.tier, shipIndex:ship.index }
}
async function snapshot(folder, archive, withDamage=true) {
  const header = path.join(folder,'tempArenaInfo.json')
  const file = path.join(folder,'temp.wowsreplay')
  const raw = await fs.promises.readFile(header,'utf8')
  const meta = JSON.parse(raw)
  if (!Array.isArray(meta.vehicles)||!meta.vehicles.length||meta.vehicles.length>128) throw new Error('等待完整名单')
  const {base,live,version} = dataset(meta,archive)
  const gameDir = path.basename(folder).toLowerCase()==='replays' ? path.dirname(folder) : folder
  const compiled = fs.existsSync(path.join(dir,'LiveReader.class'))
  const stat = await fs.promises.stat(file)
  if (!stat.size || stat.size>128*1024*1024) throw new Error('等待对局数据')
  const {stdout} = await exec(java,['-Xmx512m','-Dstdout.encoding=UTF-8','-cp',[jar,dir].join(path.delimiter),
    compiled?'LiveReader':path.join(dir,'LiveReader.java'),base,header,file],{windowsHide:true,timeout:20000})
  if ((await fs.promises.readFile(header,'utf8'))!==raw || (await fs.promises.stat(file)).size<stat.size)
    throw new Error('正在切换对局')
  const records = JSON.parse(stdout)
  const players = meta.vehicles.map((v,index)=>{
    const matches = records.filter(p=>p.name===v.name)
    const p = matches.length===1?matches[0]:null
    return { index, name:v.name, shipId:v.shipId, ...shipDetails(live,v.shipId,{archive,version,gameDir}), relation:v.relation,
      hp:p?.hp, maxHp:p?.maxHp, hpState:p?.hpState,
      division:p?.division, account:p?.account, bot:p?.bot, realm:p?.realm?.toLowerCase(), damage:withDamage?p?.damage:null }
  })
  const region = players.find(p=>p.relation===0)?.realm
  return { meta, players, region:regions.includes(region)?region:'', size:stat.size }
}

async function settlement(file, battle, archive, scratch) {
  const {base} = dataset(battle.meta,archive)
  const output = path.join(scratch,'result.json')
  try {
    await exec(java,['-Xmx2048m','-jar',jar,file,'-b',base,'-o',output,'--minimap'],{windowsHide:true,timeout:60000})
    const data = JSON.parse(await fs.promises.readFile(output,'utf8'))
    const info = data.battle_results?.playersPublicInfo
    if (!info || !battle.players.every(p=>data.players.some(v=>v.meta_id===battle.meta.vehicles[p.index].id && v.username===p.name))) return false
    for (const p of battle.players) {
      const row = info[p.account]
      if (row?.name!==p.name) continue
      if (Number.isFinite(row.damage)) p.final = row.damage
      if (row.is_alive===false) {
        p.hp=0
        p.hpState='sunk'
      }
    }
    return true
  } finally { await fs.promises.unlink(output).catch(()=>{}) }
}
function label(live,id,options) {
  return shipDetails(live,id,options).shipName
}

module.exports = {snapshot,settlement,label,dataset}
