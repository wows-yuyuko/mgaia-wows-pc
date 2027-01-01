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
    frags:avg?.frags, xp:avg?.xp, scoutingDamage:avg?.scoutingDamage, planesKilled:avg?.planesKilled }
}
function project(player, cache, now=Date.now()) {
  const {region,account,shipId} = player
  const get = kind => cache.get(key(region,account,kind))
  const flag = get('privacy')
  if (flag?.hidden) return {hidden:true}
  const summary = get('summary')
  const ships = get('ships')
  const hidePr = [summary,ships].some(row=>row?.body?.userInfo?.prStatus===1)
  const result = {}
  if (visible(summary,now)) {
    result.summary = metrics(summary.body.battleTypeInfo?.PVP,hidePr)
    result.summaryTime = summary.at
  }
  if (visible(ships,now)) {
    const ship = ships.body.shipInfo.find(s=>String(s.shipInfo?.shipId)===String(shipId))
    result.ship = metrics(ship?.typeInfo?.PVP,hidePr)
    result.shipsTime = ships.at
  }
  return result
}
module.exports = { metrics, fresh, usable, regions, key, current, visible, privacy, project }
