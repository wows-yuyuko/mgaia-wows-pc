const { gzipSync } = require('node:zlib')
const { regions } = require('../src/live/stats')

// Atomic publication: isolated per-ship drafts survive pauses, clients see complete versions only.
async function syncRanks(db, upstream, schedule) {
  const list = db.prepare('SELECT body FROM cache WHERE k=?')
  const save = db.prepare('INSERT OR REPLACE INTO cache(k,stamp,body) VALUES(?,?,?)')
  const remove = db.prepare('DELETE FROM cache WHERE k LIKE ?')
  const day = new Date().toISOString().slice(0,10)
  for (const region of regions) {
    try {
      const ships = await schedule('catalog:'+region,3,()=>upstream('catalog',{server:region}))
      if (!Array.isArray(ships) || !ships.length) throw new Error('舰船目录为空')
      const board = []
      const prefix = 'draft:'+region+':'+day+':'
      for (const ship of ships) {
        const id = Number(ship.shipId)
        if (!Number.isSafeInteger(id)||id<=0) throw new Error('舰船编号异常')
        const cached = list.get(prefix+id)
        if (cached) { board.push(...JSON.parse(cached.body)); continue }
        const entries = []
        const accounts = new Set()
        for (let page=1; ;page++) {
          const data = await schedule(prefix+id+':'+page,3,()=>upstream('rank',{server:region,shipId:id,page}))
          const rows = Array.isArray(data)?data:data?.value
          if (!Array.isArray(rows)||rows.length>50) throw new Error('榜单分页错误')
          for (const r of rows) {
            if (!Number.isSafeInteger(r.accountId)||r.accountId<=0||accounts.has(r.accountId)||
              (r.shipId && Number(r.shipId)!==id)||!(r.sortIndex>0)) throw new Error('榜单重复或错位')
            accounts.add(r.accountId)
            entries.push([r.accountId,id,r.sortIndex,r.battle,r.wins,r.damage,r.userInfo?.prStatus===1?null:r.pr?.value??null,
              ship.nameCn||ship.nameEnglish||String(id)])
          }
          if (rows.length<50) break
        }
        save.run(prefix+id,Date.now(),JSON.stringify(entries))
        board.push(...entries)
      }
      if (!board.length) throw new Error('整榜无记录')
      const at = Date.now()
      const packed = gzipSync(JSON.stringify({version:at,region,board}))
      db.exec('BEGIN')
      try {
        save.run('board:'+region,at,packed)
        save.run('version:'+region,at,JSON.stringify({at}))
        remove.run('draft:'+region+':%')
        db.exec('COMMIT')
      } catch(err) { db.exec('ROLLBACK'); throw err }
      console.log(region,board.length,packed.length)
    } catch(err) { console.warn('保留旧榜',region,err.message) }
  }
}
module.exports = {syncRanks}
