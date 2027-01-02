const {normalize} = require('../src/live/pr')

const {regions} = require('../src/live/stats')

async function refreshReference(db,upstream) {
  const bands = await upstream('colors',{})
  const failures = []
  for (const region of regions) {
    try { await refreshRegion(db,upstream,region,bands) }
    catch (err) { failures.push(region+' '+err.message) }
  }
  if (failures.length) throw new Error(failures.join(', '))
}

async function refreshRegion(db,upstream,region,bands) {
  const rows = await upstream('baseline',{server:region})
  const ships = Object.entries(rows).map(([id,row])=>{
    if (String(row.shipId)!==id) throw new Error('PR 舰船 ID 不匹配')
    return {shipId:row.shipId,damage:row.damage,frags:row.frags,wins:row.wins}
  })
  const data = {region,ships,colors:bands.map(x=>[x.value,x.color])}
  normalize(region,data)
  const key='pr:'+region
  const old=db.prepare('SELECT body FROM cache WHERE k=?').get(key)
  const previous=old && JSON.parse(old.body)
  if (previous && JSON.stringify(previous.data)===JSON.stringify(data)) return
  const at=Date.now()
  db.prepare('INSERT OR REPLACE INTO cache(k,stamp,body) VALUES(?,?,?)').run(key,at,JSON.stringify({key,at,data}))
}
module.exports = {refreshReference}
