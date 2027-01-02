const {normalize} = require('../src/live/pr')

async function refreshReference(db,upstream) {
  const rows = await upstream('baseline',{})
  const ships = Object.entries(rows).map(([id,row])=>{
    if (String(row.shipId)!==id) throw new Error('PR 舰船 ID 不匹配')
    return {shipId:row.shipId,damage:row.damage,frags:row.frags,wins:row.wins}
  })
  const bands = await upstream('colors',{})
  const data = {region:'asia',ships,colors:bands.map(x=>[x.value,x.color])}
  normalize('asia',data)
  const key='pr:asia'
  const old=db.prepare('SELECT body FROM cache WHERE k=?').get(key)
  const previous=old && JSON.parse(old.body)
  if (previous && JSON.stringify(previous.data)===JSON.stringify(data)) return
  const at=Date.now()
  db.prepare('INSERT OR REPLACE INTO cache(k,stamp,body) VALUES(?,?,?)').run(key,at,JSON.stringify({key,at,data}))
}
module.exports = {refreshReference}
