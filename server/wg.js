// EU random battles. Keep the application ID on the cache server.
const fields = ['battles','wins','damage_dealt','frags','xp','planes_killed','damage_scouting']

async function request(endpoint, account, columns) {
  const params = new URLSearchParams({
    application_id: process.env.WG_APPLICATION_ID,
    account_id: String(account),
    fields: columns.join(',')
  })
  const response = await fetch('https://api.worldofwarships.eu/wows/'+endpoint+'/?'+params,{
    signal: AbortSignal.timeout(180000), redirect: 'error'
  })
  if (!response.ok) throw new Error('WG HTTP '+response.status)
  const result = await response.json()
  if (result.status !== 'ok') throw new Error('WG API '+Number(result.error?.code))
  const record = result.data?.[account]
  if (!record) throw new Error('WG 未返回玩家记录')
  return record
}

function stats(pvp) {
  if (!pvp || !['battles','wins','damage_dealt','frags'].every(k=>Number.isFinite(pvp[k])))
    throw new Error('WG 随机战数据不完整')
  const battle = pvp.battles
  const average = total => battle && Number.isFinite(total) ? total / battle : null
  return {
    battleInfo:{battle, wins:pvp.wins},
    avgInfo:{
      damage:average(pvp.damage_dealt), frags:average(pvp.frags), xp:average(pvp.xp),
      planesKilled:average(pvp.planes_killed), scoutingDamage:average(pvp.damage_scouting)
    },
    totals:pvp
  }
}

async function euStats(kind,account) {
  const userInfo = {accountId:account, source:'wg-eu'}
  if (kind==='summary') {
    const profile = await request('account/info',account,
      ['account_id','hidden_profile',...fields.map(k=>'statistics.pvp.'+k)])
    if (profile.account_id!==account) throw new Error('WG 账号不符')
    if (profile.hidden_profile===true) return {userInfo:{...userInfo,isHidden:true}}
    if (profile.hidden_profile!==false) throw new Error('WG 未返回公开状态')
    return {userInfo,battleTypeInfo:{PVP:{battleInfo:stats(profile.statistics?.pvp)}}}
  }
  const ships = await request('ships/stats',account,['ship_id',...fields.map(k=>'pvp.'+k)])
  if (!Array.isArray(ships)) throw new Error('WG 缺少分舰数据')
  return {userInfo,shipInfo:ships.map(ship=>{
    if (!Number.isSafeInteger(ship.ship_id)) throw new Error('WG 舰船编号无效')
    return {shipInfo:{shipId:ship.ship_id},typeInfo:{PVP:{shipInfo:stats(ship.pvp)}}}
  })}
}
module.exports = {euStats,stats}
