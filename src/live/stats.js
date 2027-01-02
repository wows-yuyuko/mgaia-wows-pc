const hour = 3600000
const fresh = 6 * hour
const usable = 168 * hour
const regions = ['cn','asia','eu','na','ru']
const key = (region,id,kind) => ['stat',region,id,kind].join(':')
const current = (row,now=Date.now()) => row && now - row.at < fresh
const visible = (row,now=Date.now()) => row && now - row.at <= usable && !row.hidden
const privacy = (region,id) => key(region,id,'privacy')
function metrics(node, hidden) {
  const info = node?.shipInfo || node?.battleInfo
  const avg = info?.avgInfo
  const battle = info?.battleInfo
  if (!battle?.battle) return null
  const win = avg?.win >= 0 ? avg.win : battle.wins * 100 / battle.battle
  return { battle:battle.battle, win, damage:avg?.damage, pr:hidden ? null : node.prInfo?.value,
    prColor:hidden ? null : node.prInfo?.color,
    frags:avg?.frags, xp:avg?.xp, scoutingDamage:avg?.scoutingDamage, planesKilled:avg?.planesKilled }
}
function direct(row,region) {
  const source = row?.body?.userInfo?.source
  return source==='wg-'+region || source==='vortex-'+region
}
function findShip(row,shipId) {
  const list=row?.body?.shipInfo
  return Array.isArray(list) && list.find(s=>Number(s.shipInfo?.shipId)===Number(shipId))
}
function project(player, cache, now=Date.now(), reference) {
  const {region,account,shipId} = player
  const get = kind => cache.get(key(region,account,kind))
  const flag = get('privacy')
  if (flag?.hidden) return {hidden:true}
  const summary = get('summary')
  const ships = get('ships')
  const hidePr = [summary,ships].some(row=>row?.body?.userInfo?.prStatus===1 || direct(row,region))
  const result = {}
  if (visible(summary,now)) {
    result.summary = metrics(summary.body.battleTypeInfo?.PVP,hidePr)
    result.summaryTime = summary.at
  }
  if (visible(ships,now)) {
    const ship = findShip(ships,shipId)
    result.ship = metrics(ship?.typeInfo?.PVP,hidePr)
    result.shipsTime = ships.at
    if ((reference || direct(ships,region)) && ![summary,ships].some(row=>row?.body?.userInfo?.prStatus===1)) {
      const rating = require('./pr').calculate(ships.body.shipInfo,Number(shipId),reference)
      if (result.ship && rating.battles) {
        if (rating.current) Object.assign(result.ship,rating.current)
        else result.ship.prNote='暂无基准'
      }
      if (result.summary && result.summary.battle===rating.battles) {
        if (rating.summary) Object.assign(result.summary,rating.summary)
        else result.summary.prNote='暂无基准'
        result.summary.excluded=rating.excluded
      }
    }
  }
  return result
}
module.exports = { metrics, fresh, usable, regions, key, current, visible, privacy, project, direct, findShip }
