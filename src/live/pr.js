// The reference table contains expected per-battle damage, frags and win percentage.
const colors = [
  [0,'#828282'],[750,'#F44336'],[1100,'#FF9800'],[1350,'#FFC107'],
  [1550,'#8BC34A'],[1750,'#4CAF50'],[2100,'#00BCD4'],[2450,'#9C27B0'],[2450,'#673AB7']
]

function normalize(region, data) {
  if (data.region !== region || !Array.isArray(data.ships) || !data.ships.length)
    throw new Error('PR 基准表区服不符或为空')
  const ships = new Map()
  for (const row of data.ships) {
    const {shipId,damage,frags,wins} = row
    if (!Number.isSafeInteger(shipId) || shipId<=0 || ships.has(shipId) ||
        ![damage,frags,wins].every(v=>Number.isFinite(v)&&v>=0) || wins>100)
      throw new Error('PR 舰船基准值无效')
    ships.set(shipId,row)
  }
  const bands = data.colors || colors
  if (!Array.isArray(bands) || bands.length<2 || bands[0]?.[0]!==0 ||
      !bands.every(([limit,color],i)=>Number.isSafeInteger(limit) && (!i || limit>=bands[i-1][0]) &&
        /^#[a-f0-9]{6}$/i.test(color))) throw new Error('PR 分档无效')
  return {ships,bands}
}

function score(actual,expected,bands) {
  const normalized = (ratio,min)=>Math.max(0,(ratio-min)/(1-min))
  const pr = Math.round(700*normalized(actual.damage/expected.damage,0.4)
    + 300*normalized(actual.frags/expected.frags,0.1)
    + 150*normalized(actual.wins/expected.wins,0.7))
  const band = bands.find(([limit])=>pr<limit) || bands.at(-1)
  return {pr,prColor:pr===0?bands[0][1]:band[1]}
}

function calculate(list, currentId, reference) {
  const actual = {damage:0,frags:0,wins:0}
  const expected = {damage:0,frags:0,wins:0}
  let excluded=0
  let current=null
  let battles=0
  for (const ship of list) {
    const id = ship.shipInfo.shipId
    const node = ship.typeInfo?.PVP
    const info = node?.shipInfo || node?.battleInfo
    const p = info?.totals || info?.battleInfo
    if (!p) continue
    const count = p.battles ?? p.battle
    if (!count) continue
    battles+=count
    const base = reference?.ships.get(id)
    if (!base?.damage || !base.frags || !base.wins) {
      excluded+=count
      continue
    }
    const user = {
      damage:p.damage_dealt ?? p.damage ?? info.avgInfo?.damage*count,
      frags:p.frags ?? info.avgInfo?.frags*count,
      wins:p.wins
    }
    if (!Object.values(user).every(Number.isFinite)) return {current,summary:null,battles:0,excluded:0}
    const target = {damage:base.damage*count,frags:base.frags*count,wins:base.wins*count/100}
    for (const k of ['damage','frags','wins']) {
      actual[k]+=user[k]
      expected[k]+=target[k]
    }
    if (id===currentId) current=score(user,target,reference.bands)
  }
  const summary = expected.damage ? score(actual,expected,reference.bands) : null
  return {summary,current,excluded,battles}
}
module.exports = {normalize,calculate,colors}
