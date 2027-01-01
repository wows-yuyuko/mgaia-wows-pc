const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { initDb } = require('../server')
const { service } = require('../server/service')
const { openCache } = require('../src/live/sqlite')
const { createClient, batchPlan } = require('../src/live/client')
const { fresh, usable, current, visible, key } = require('../src/live/stats')

async function test() {
  const dir = fs.mkdtempSync(path.join(process.cwd(),'live-check-'))
  const cache = openCache(dir)
  const db = initDb(':memory:')
  let hits=0
  const stats = {battleInfo:{battle:79,wins:39},avgInfo:{win:49.37,damage:67012},fragsInfo:{}}
  const info = {prInfo:{value:1321},shipInfo:stats}
  const data = {userInfo:{accountId:12},battleTypeInfo:{PVP:info},
    shipInfo:[{shipInfo:{shipId:15},typeInfo:{PVP:{battleInfo:stats,prInfo:info.prInfo}}}]}
  let partial = false
  const {server,sync} = service(db,async(kind,args)=>{
    if (kind==='catalog') return [{shipId:15,nameCn:'测试船'}]
    if (kind==='rank') {
      if (partial) throw new Error('模拟漏页')
      return {value:[{accountId:12,shipId:15,sortIndex:321,battle:79,wins:49.37,damage:67012,pr:info.prInfo}]}
    }
    hits++
    return data
  })
  const client = createClient(cache,randomUUID())
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url = 'http://127.0.0.1:'+server.address().port
    const account = 12
    const match = () => ({region:'eu',players:[{account,shipId:15}]})
    assert.ok(!current({at:0},fresh))
    assert.ok(visible({at:0},usable))
    assert.ok(!visible({at:0},usable+1))
    await sync()
    const version = db.prepare("SELECT stamp FROM cache WHERE k='version:eu'").get().stamp
    const a=match()
    const b=match()
    const second=createClient(cache,randomUUID())
    await Promise.all([client.query(a,{url,columns:[]},()=>{}),second.query(b,{url,columns:[]},()=>{})])
    second.stop()
    assert.equal(hits,2)
    assert.equal(a.players[0].stats.summary.pr,1321)
    assert.equal(a.players[0].stats.ship.damage,67012)
    assert.equal(a.players[0].ranks[0].rank,321)
    assert.equal(a.rankTime,version)
    const c=match()
    await client.query(c,{url:'',columns:[]},()=>{})
    assert.equal(c.players[0].stats.ship.win,49.37)
    const local = await cache.read([key('eu',account,'summary'),key('eu',account,'ships')])
    const map=new Map(local.map(r=>[r.key,r]))
    assert.deepEqual(batchPlan(c.players,map,'eu',[]),[])
    c.players[0].shipId=17
    assert.equal(batchPlan(c.players,map,'eu',[])[0].kind,'check')
    await cache.write([{key:'stat:eu:1:summary',at:1,body:{}}])
    assert.equal(await cache.clean(),1)
    assert.equal((await cache.read(['rank:eu'])).length,1)
    partial=true
    await sync()
    assert.equal(db.prepare("SELECT stamp FROM cache WHERE k='version:eu'").get().stamp,version)
    console.log('SQLite, shared queue, offline hits, ranking and expiry checks passed')
  } finally {
    client.stop()
    cache.close()
    server.close()
    db.close()
    setTimeout(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}),400)
  }
}
test().catch(err=>{ console.error(err);process.exitCode=1 })
