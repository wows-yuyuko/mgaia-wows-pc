const assert = require('node:assert/strict')
assert.equal(typeof require('../src/live/controller').createLive, 'function')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { initDb, upstream } = require('../server')
const { service } = require('../server/service')
const { openCache } = require('../src/live/sqlite')
const { createClient, batchPlan } = require('../src/live/client')
const { fresh, usable, current, visible, key } = require('../src/live/stats')

async function retryChecks() {
  const calls = []
  const start = Date.now()
  const original = Date.now
  let now = start
  const db = {read:async()=>[],write:async()=>{}}
  const match = {region:'eu',players:[{account:42,shipId:15}]}
  const options = {url:'http://127.0.0.1',columns:[]}
  const fake = async (url,body) => {
    if (!body) throw new Error('无榜单')
    calls.push([now-start,body.items.map(x=>x.kind)])
    if (calls.length>5) throw new Error('超出预算')
    const id = kind=>key('eu',42,kind)
    return { rows:[],pending:calls.length===1?[id('summary')]:[],failed:[id('ships')] }
  }
  const wait = async ms=>{ now+=ms }
  const local = createClient(db,randomUUID(),wait,fake)
  try {
    Date.now = ()=>now
    await local.query(match,options,()=>{})
    assert.deepEqual(calls.map(c=>c[1]),[['summary','ships'],['summary'],['ships'],['ships']])
    assert.equal(match.players[0].lookup.ship,'查询失败')
    assert.equal(match.players[0].lookup.summary,undefined)
    assert.ok(calls[2][0]>=65000 && calls[2][0]<=75000)
    assert.equal(calls[3][0]-calls[2][0],120000)
    await local.query(match,options,()=>{})
    assert.deepEqual(calls[4][1],['summary'])
    let attempts=0
    const recover = createClient(db,randomUUID(),wait,async(url,body)=>{
      if (!body) throw new Error('无榜单')
      attempts++
      return {rows:[],pending:[],failed:attempts===1?[key('eu',42,'summary')]:[]}
    })
    await recover.query(match,options,()=>{})
    assert.equal(attempts,2)
    assert.equal(match.network,'查询完成')
    recover.stop()
    let stopped=0
    const cancel = createClient(db,randomUUID(),async(ms,v,{signal})=>{
      cancel.stop()
      signal.throwIfAborted()
    },async(url,body)=>{
      if (!body) throw new Error('无榜单')
      stopped++
      return {rows:[],pending:[],failed:[key('eu',42,'summary')]}
    })
    await assert.rejects(cancel.query(match,options,()=>{}),{name:'AbortError'})
    assert.equal(stopped,1)
  } finally {
    local.stop()
    Date.now=original
  }
}

async function euChecks() {
  const originalFetch = global.fetch
  const originalId = process.env.WG_APPLICATION_ID
  process.env.WG_APPLICATION_ID = 'test-only'
  const pvp = {battles:5,wins:3,damage_dealt:150000,frags:4}
  const args = {server:'eu',accountId:42}
  let record
  try {
    global.fetch = async url=>{
      assert.equal(new URL(url).hostname,'api.worldofwarships.eu')
      return Response.json({status:'ok',data:{42:record}})
    }
    record = {account_id:42,hidden_profile:true}
    assert.equal((await upstream('summary',args)).userInfo.isHidden,true)
    record = null
    await assert.rejects(upstream('summary',args),/未返回玩家记录/)
    record = {account_id:42,hidden_profile:false,statistics:{pvp}}
    const summary = await upstream('summary',args)
    record = [{ship_id:15,pvp}]
    const ships = await upstream('ships',args)
    const rows = new Map([[key('eu',42,'summary'),{at:Date.now(),body:summary}],
      [key('eu',42,'ships'),{at:Date.now(),body:ships}]])
    const result = require('../src/live/stats').project({account:42,region:'eu',shipId:15},rows)
    assert.equal(result.summary.win,60)
    assert.equal(result.ship.damage,30000)
    assert.equal(result.ship.frags,0.8)
    assert.equal(result.summary.pr,null)
    assert.equal(result.summary.prNote,'暂无基准')
    const {normalize,calculate}=require('../src/live/pr')
    const table={region:'eu',ships:[{shipId:15,damage:30000,frags:0.8,wins:60}]}
    assert.throws(()=>normalize('asia',table))
    const ref=normalize('eu',table)
    const scored=require('../src/live/stats').project({account:42,region:'eu',shipId:15},rows,Date.now(),ref)
    assert.equal(scored.summary.pr,1150)
    assert.equal(scored.ship.pr,1150)
    assert.equal(scored.summary.prColor,'#FFC107')
    const extra=structuredClone(ships.shipInfo[0])
    extra.shipInfo.shipId=16
    const mixed=calculate([...ships.shipInfo,extra],16,ref)
    assert.equal(mixed.excluded,5)
    assert.equal(mixed.summary.pr,1150)
    assert.equal(mixed.current,null)
    const empty=normalize('eu',{region:'eu',ships:[{shipId:15,damage:30000,frags:0,wins:60}]})
    assert.equal(calculate(ships.shipInfo,15,empty).summary,null)
    assert.equal(ships.shipInfo[0].typeInfo.PVP.shipInfo.totals.wins,3)
  } finally {
    global.fetch = originalFetch
    if (originalId===undefined) delete process.env.WG_APPLICATION_ID
    else process.env.WG_APPLICATION_ID=originalId
  }
}

async function vortexChecks() {
  const {parseProfile,profile}=require('../server/vortex')
  const pvp={battles_count:4,wins:3,damage_dealt:80000,frags:4,exp:4000,planes_killed:2,scouting_damage:20000}
  const payload = record=>({status:'ok',data:{42:record}})
  const publicStats = statistics=>payload({visibility_settings:false,statistics})
  const sample = publicStats({15:{pvp},16:{pvp:{}},17:{pvp:{...pvp,battles_count:1,wins:0}}})
  const data=parseProfile(sample,42)
  const summary=data.battleTypeInfo.PVP.battleInfo
  assert.equal(summary.battleInfo.battle,5)
  assert.equal(summary.battleInfo.wins,3)
  assert.equal(summary.avgInfo.damage,32000)
  assert.equal(summary.avgInfo.xp,1600)
  assert.equal(data.shipInfo.length,2)
  assert.equal(data.shipInfo[0].typeInfo.PVP.shipInfo.totals.damage_dealt,80000)
  assert.equal(parseProfile(payload({hidden_profile:true}),42).userInfo.isHidden,true)
  assert.throws(()=>parseProfile(sample,43))
  assert.throws(()=>parseProfile(publicStats({15:{pvp:{wins:3}}}),42))
  assert.throws(()=>parseProfile(publicStats({15:{pvp:{}}}),42))
  assert.throws(()=>parseProfile(payload({statistics:{15:{pvp}}}),42))
  await assert.rejects(profile(-1))
  const savedFetch=global.fetch
  try {
    global.fetch = async (url,opts)=>{
      assert.equal(url,'https://vortex.worldofwarships.eu/api/accounts/42/ships/pvp/')
      assert.equal(opts.redirect,'error')
      assert.equal(opts.headers,undefined)
      return Response.json(sample)
    }
    assert.deepEqual(await upstream('profile',{server:'eu',accountId:42}),data)
    global.fetch = async ()=>new Response(null,{status:429})
    await assert.rejects(profile(42),err=>err.allowFallback===false)
    global.fetch = async ()=>new Response(null,{status:503})
    await assert.rejects(profile(42),err=>err.allowFallback===true)
  } finally {global.fetch=savedFetch}

  const db=initDb(':memory:')
  let hits=0
  const {batch,server}=service(db,async(kind,args)=>{
    assert.equal(kind,'profile')
    hits++
    return args.accountId===42?data:{userInfo:{accountId:args.accountId,isHidden:true}}
  },{vortexEU:true})
  const input={region:'eu',client:randomUUID(),session:randomUUID(),
    items:[42,43].flatMap(id=>['summary','ships'].map(kind=>({kind,id})))}
  try {
    assert.equal(batch(input,'local').pending.length,4)
    batch({...input,client:randomUUID()},'local')
    await new Promise(resolve=>setImmediate(resolve))
    const answer=batch(input,'local')
    assert.equal(hits,2)
    assert.equal(answer.rows.filter(row=>row.hidden).length,1)
    assert.equal(answer.rows.length,3)
    assert.equal(answer.pending.length,0)
    assert.equal(answer.failed.length,0)
    assert.equal(hits,2)
  } finally {server.close();db.close()}

  // A private fallback profile must also stop the ship query.
  const originalId=process.env.WG_APPLICATION_ID
  process.env.WG_APPLICATION_ID='fallback-test'
  const fallbackDb=initDb(':memory:')
  const calls=[]
  const fallback=service(fallbackDb,async kind=>{
    calls.push(kind)
    if (kind==='profile') throw Object.assign(new Error('503'),{allowFallback:true})
    return {userInfo:{accountId:42,isHidden:true}}
  })
  try {
    const one={...input,items:input.items.filter(item=>item.id===42)}
    fallback.batch(one,'local')
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(calls,['profile','summary'])
    assert.equal(fallback.batch(one,'local').rows[0].hidden,true)
  } finally {
    fallback.server.close()
    fallbackDb.close()
    if(originalId===undefined) delete process.env.WG_APPLICATION_ID
    else process.env.WG_APPLICATION_ID=originalId
  }
}

async function test() {
  await vortexChecks()
  await euChecks()
  await retryChecks()
  const dir = fs.mkdtempSync(path.join(process.cwd(),'live-check-'))
  const cache = openCache(dir)
  const db = initDb(':memory:')
  const mock = require('node:http').createServer((req,res)=>{
    res.end(JSON.stringify({code:req.url.includes('accountId=73')?541:500,data:null}))
  })
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve))
  const previous = process.env.WOWS_API
  process.env.WOWS_API = 'http://127.0.0.1:'+mock.address().port
  let privateHits=0
  let hits=0
  const stats = {battleInfo:{battle:79,wins:39},avgInfo:{win:49.37,damage:67012},fragsInfo:{}}
  const info = {prInfo:{value:1321,color:'#008000'},shipInfo:stats}
  const data = {userInfo:{accountId:12},battleTypeInfo:{PVP:info},
    shipInfo:[{shipInfo:{shipId:15},typeInfo:{PVP:{battleInfo:stats,prInfo:info.prInfo}}}]}
  let partial = false
  const {server,sync} = service(db,async(kind,args)=>{
    if (kind==='catalog') return [{shipId:15,nameCn:'测试船'}]
    if (kind==='rank') {
      if (partial) throw new Error('模拟漏页')
      return {value:[{accountId:12,shipId:15,sortIndex:321,battle:79,wins:49.37,damage:67012,pr:info.prInfo}]}
    }
    if (args.accountId===73) {
      privateHits++
      return upstream(kind,{...args,server:'asia'})
    }
    hits++
    return data
  },{vortexEU:false}) // legacy cache and 541 compatibility
  const client = createClient(cache,randomUUID())
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url = 'http://127.0.0.1:'+server.address().port
    await require('../server/reference').refreshReference(db,async kind=>kind==='baseline'
      ? {15:{shipId:15,damage:30000,frags:0.8,wins:60}}
      : [{value:0,color:'#000000'},{value:750,color:'#008000'}])
    for (const region of require('../src/live/stats').regions) {
      const table=await (await fetch(url+'/pr?region='+region)).json()
      assert.equal(table.data.region,'asia')
      assert.equal(table.data.ships[0].frags,0.8)
      assert.equal(table.data.ships[0].wins,60)
    }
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
    assert.equal(a.players[0].stats.summary.prColor,'#008000')
    assert.equal(a.players[0].stats.ship.prColor,'#008000')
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
    await assert.rejects(upstream('summary',{server:'asia',accountId:74}),/500/)
    const hidden = {region:'eu',players:[{account:73,shipId:15}]}
    await client.query(hidden,{url,columns:['today','week']},()=>{})
    assert.deepEqual(hidden.players[0].stats,{hidden:true})
    const count = privateHits
    assert.ok(count>0)
    await client.query(hidden,{url,columns:['today','week']},()=>{})
    assert.equal(privateHits,count)
    const offline = {region:'eu',players:[{account:73,shipId:15}]}
    await client.query(offline,{url:'',columns:[]},()=>{})
    assert.deepEqual(offline.players[0].stats,{hidden:true})
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cache WHERE k LIKE 'stat:eu:73:%'").get().n,1)
    partial=true
    await sync()
    assert.equal(db.prepare("SELECT stamp FROM cache WHERE k='version:eu'").get().stamp,version)
    console.log('SQLite, shared queue, offline hits, ranking and expiry checks passed')
  } finally {
    client.stop()
    cache.close()
    mock.close()
    if (previous===undefined) delete process.env.WOWS_API
    else process.env.WOWS_API=previous
    server.close()
    db.close()
    setTimeout(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}),400)
  }
}
test().catch(err=>{ console.error(err);process.exitCode=1 })
