// Public random-battle records. Each account belongs to one realm.
const hosts = {
  eu:'vortex.worldofwarships.eu', na:'vortex.worldofwarships.com',
  asia:'vortex.worldofwarships.asia', cn:'vortex.wowsgame.cn', ru:'vortex.korabli.su'
}
const {stats} = require('./wg')

function parseProfile(payload, account, region) {
  const record = payload?.data?.[account]
  if (payload?.status!=='ok' || !record) throw new Error('Vortex 未返回玩家记录')
  const userInfo = {accountId:account,source:'vortex-'+region}
  if (record.hidden_profile===true) return {userInfo:{...userInfo,isHidden:true}}
  if (record.visibility_settings!==false || !record.statistics || Array.isArray(record.statistics) ||
      typeof record.statistics!=='object') throw new Error('Vortex 公开状态或分舰数据异常')

  const totals = {battles:0,wins:0,damage_dealt:0,frags:0,xp:0,planes_killed:0,damage_scouting:0}
  const shipInfo = []
  for (const [id,entry] of Object.entries(record.statistics)) {
    const shipId = Number(id)
    if (!Number.isSafeInteger(shipId) || shipId<=0 || String(shipId)!==id || !entry || typeof entry!=='object')
      throw new Error('Vortex 舰船记录无效')
    const p = entry.pvp
    if (p==null || p.battles_count===0) continue
    if (typeof p!=='object' || Array.isArray(p)) throw new Error('Vortex 随机战记录无效')
    if (!Object.keys(p).length) continue
    const battles = p.battles_count
    if (![battles,p.wins,p.damage_dealt,p.frags].every(n=>Number.isSafeInteger(n)&&n>=0) ||
        p.wins>battles) throw new Error('Vortex 随机战数据异常')
    const row = {battles,wins:p.wins,damage_dealt:p.damage_dealt,frags:p.frags,
      xp:p.exp,planes_killed:p.planes_killed,damage_scouting:p.scouting_damage}
    for (const field of Object.keys(totals)) {
      if (!Number.isFinite(row[field])) totals[field]=null
      else if (totals[field]!==null) totals[field]+=row[field]
    }
    shipInfo.push({shipInfo:{shipId},typeInfo:{PVP:{shipInfo:stats(row)}}})
  }
  if (!shipInfo.length) throw new Error('Vortex 未返回可用随机战场次')
  return {userInfo,battleTypeInfo:{PVP:{battleInfo:stats(totals)}},shipInfo}
}

async function load(account,region,path) {
  if (!Object.hasOwn(hosts,region)) throw new Error('未知区服')
  if (!Number.isSafeInteger(account) || account<=0) throw new Error('玩家编号无效')
  const url = 'https://'+hosts[region]+'/api/accounts/'+account+'/'+path
  let response
  try {
    response = await fetch(url,{signal:AbortSignal.timeout(180000),redirect:'manual'})
  } catch (err) {
    throw Object.assign(new Error('Vortex 连接失败或超时'),{allowFallback:err instanceof TypeError || err.name==='TimeoutError'})
  }
  if (!response.ok) throw Object.assign(new Error('Vortex HTTP '+response.status),
    {allowFallback:response.status>=500})
  let json
  try { json = await response.json() }
  catch (err) {
    throw Object.assign(new Error('Vortex 响应读取失败'),{allowFallback:err.name==='TimeoutError' || err.cause?.code==='UND_ERR_SOCKET' || err.cause?.code==='ECONNRESET'})
  }
  return json
}

// A known hidden account must be explicitly public before fetching any ship list.
async function privacyStatus(account,region) {
  const json = await load(account,region,'')
  const record = json?.data?.[account]
  if (json?.status!=='ok' || !record) throw new Error('账号公开状态缺失')
  const userInfo = {accountId:account,source:'vortex-'+region}
  if (record.hidden_profile===true) return {userInfo:{...userInfo,isHidden:true}}
  if (record.visibility_settings!==false || record.hidden_profile!=null && record.hidden_profile!==false)
    throw new Error('账号公开状态不明确')
  return {userInfo:{...userInfo,isHidden:false}}
}

async function profile(account,region) {
  return parseProfile(await load(account,region,'ships/pvp/'),account,region)
}

module.exports = {profile,parseProfile,privacyStatus}
