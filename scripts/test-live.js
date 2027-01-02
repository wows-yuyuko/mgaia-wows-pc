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

async function privacyChecks(cache,sample) {
  const {maintain}=require('../server')
  const db=initDb(':memory:')
  const id=87, region='eu', now=Date.now()
  const k=kind=>key(region,id,kind)
  const oldAt=now-fresh
  const hidden={key:k('privacy'),at:oldAt,hidden:true}
  const stale={key:k('ships'),body:sample,at:now}
  const roster=()=>({region,players:[{account:id,shipId:17}]})
  const old=new Map([[hidden.key,hidden],[stale.key,stale],[k('summary'),{at:now,body:sample}]])
  const plan=()=>batchPlan(roster().players,old,region,now)
  assert.deepEqual(plan(),[{id,kind:'summary',at:0,privacyAt:oldAt}])
  assert.deepEqual(batchPlan(roster().players,old,region,now-1),[])
  const read=()=>cache.read(['privacy','summary','ships','today','week'].map(k))
  await cache.write([stale,{...stale,key:k('summary')},{...stale,key:k('week')}])
  await cache.write([hidden])
  await cache.write([stale])
  assert.deepEqual(await read(),[hidden])
  const remote=db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)')
  const seed=row=>remote.run(row.key,row.at,JSON.stringify(row))
  seed(hidden)
  const input={region,client:randomUUID(),session:randomUUID(),items:plan()}
  const calls=[]
  let state='hidden'
  const {server,batch}=service(db,async(kind,args)=>{
    calls.push(kind)
    assert.deepEqual(args,{accountId:id,server:region})
    if (kind==='privacy') {
      if (state==='error') throw Object.assign(new Error('模拟隐私超时'),{allowFallback:true})
      return {userInfo:{accountId:id,isHidden:state==='hidden'}}
    }
    assert.equal(kind,'profile')
    return {...sample,userInfo:{...sample.userInfo,accountId:id}}
  })
  const options={url:'http://local',ranks:false}
  const sent=[]
  const client=createClient(cache,input.client,async()=>new Promise(r=>setTimeout(r,10)),async(url,body)=>{
    if (!body) throw Error('测试跳过基准')
    sent.push(body.items)
    if (sent.length>18) throw Error('重复轮询')
    return batch(body,'local')
  })
  const alone=roster()
  try {
    const observed=[]
    await client.query(alone,options,()=>observed.push(alone.players[0].stats))
    assert.deepEqual(calls,['privacy'])
    assert.ok(observed.every(v=>v.hidden && !v.ship && !v.summary))
    assert.ok(sent.every(items=>items.length===1 && items[0].kind==='summary' && !items[0].shipId))
    const [freshFlag]=await read()
    assert.ok(freshFlag.hidden && freshFlag.at>oldAt)
    const count=sent.length
    await client.query(roster(),options,()=>{})
    assert.equal(sent.length,count)
    // Both maintenance jobs must retain even a very old private account.
    const expired={...hidden,at:1}
    seed(expired)
    maintain(db,new Date())
    const getFlag=()=>JSON.parse(db.prepare('SELECT body FROM cache WHERE k=?').get(k('privacy')).body)
    assert.deepEqual(getFlag(),expired)
    // A new desktop may ask for a ship while only the server knows about privacy.
    state='error'
    const cold={...input,session:randomUUID(),items:[{id,kind:'ships',shipId:17,at:0}]}
    const check=batch(cold,'local')
    assert.deepEqual(check.rows,[expired])
    assert.deepEqual(check.pending,[k('summary')])
    await new Promise(r=>setTimeout(r,10))
    assert.deepEqual(calls,['privacy','privacy'])
    assert.deepEqual(getFlag(),expired)
    assert.deepEqual(batch(cold,'local').rows,[expired])
    // A fresh cache service has no failure cooldown but knows the old restriction.
    const second=initDb(':memory:')
    second.prepare('INSERT INTO cache VALUES(?,?,?)').run(hidden.key,1,JSON.stringify(expired))
    const openCalls=[]
    const restored=service(second,async(kind,args)=>{
      openCalls.push(kind)
      if (kind==='privacy') return {userInfo:{accountId:id,isHidden:false}}
      assert.equal(kind,'profile')
      return {...sample,userInfo:{...sample.userInfo,accountId:id}}
    })
    const realNow=Date.now
    const replay=createClient(cache,randomUUID(),async()=>new Promise(r=>setTimeout(r,10)),async(url,body)=>{
      if (!body) throw Error('测试跳过基准')
      return restored.batch(body,'local')
    })
    try {
        Date.now = ()=>freshFlag.at+fresh
      const first=roster()
      await replay.query(first,options,()=>{})
      assert.deepEqual(openCalls,['privacy','profile'])
      assert.ok(first.players[0].stats.summary)
      assert.equal(first.players[0].stats.ship,null)
      assert.ok(alone.players[0].stats.summary)
      assert.equal((await read()).length,3)
      await replay.query(roster(),options,()=>{})
      assert.deepEqual(openCalls,['privacy','profile','profile'])
      const flag = {key:k('privacy'),at:Date.now()+50,hidden:true}
      await cache.write([flag])
      assert.deepEqual(first.players[0].stats,alone.players[0].stats)
      assert.deepEqual(alone.players[0].stats,{hidden:true})
      assert.deepEqual((await read()),[flag])
    } finally {Date.now=realNow;replay.stop();restored.server.close();second.close()}
  } finally {client.stop();server.close();db.close()}
}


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
    for (const [server,host] of Object.entries({eu:'api.worldofwarships.eu',na:'api.worldofwarships.com',asia:'api.worldofwarships.asia'})) {
      const urls=[]
      global.fetch=async url=>{
        urls.push(new URL(url).hostname)
        return Response.json({status:'ok',data:{42:{account_id:42,hidden_profile:true}}})
      }
      await upstream('summary',{server,accountId:42})
      assert.deepEqual(urls,[host])
    }
    for (const server of ['ru','cn']) await assert.rejects(upstream('summary',{server,accountId:42}),/未配置/)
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
  const data=parseProfile(sample,42,'eu')
  const summary=data.battleTypeInfo.PVP.battleInfo
  assert.equal(summary.battleInfo.battle,5)
  assert.equal(summary.battleInfo.wins,3)
  assert.equal(summary.avgInfo.damage,32000)
  assert.equal(summary.avgInfo.xp,1600)
  assert.equal(data.shipInfo.length,2)
  assert.equal(data.shipInfo[0].typeInfo.PVP.shipInfo.totals.damage_dealt,80000)
  assert.equal(parseProfile(payload({hidden_profile:true}),42,'eu').userInfo.isHidden,true)
  assert.throws(()=>parseProfile(sample,43))
  assert.throws(()=>parseProfile(publicStats({15:{pvp:{wins:3}}}),42))
  assert.throws(()=>parseProfile(publicStats({15:{pvp:{}}}),42))
  assert.throws(()=>parseProfile(payload({statistics:{15:{pvp}}}),42))
  await assert.rejects(profile(-1,'eu'))
  const savedFetch=global.fetch
  try {
    global.fetch = async (url,opts)=>{
      assert.equal(url,'https://vortex.worldofwarships.eu/api/accounts/42/ships/pvp/')
      assert.equal(opts.redirect,'manual')
      assert.equal(opts.headers,undefined)
      return Response.json(sample)
    }
    assert.deepEqual(await upstream('profile',{server:'eu',accountId:42}),data)
    for (const [server,host] of Object.entries({
      cn:'vortex.wowsgame.cn',eu:'vortex.worldofwarships.eu',na:'vortex.worldofwarships.com',
      asia:'vortex.worldofwarships.asia',ru:'vortex.korabli.su'
    })) {
      const seen=[]
      global.fetch=async url=>{seen.push(new URL(url).hostname);return Response.json(sample)}
      const result=await upstream('profile',{server,accountId:42})
      assert.equal(result.userInfo.source,'vortex-'+server)
      assert.deepEqual(seen,[host])
      for (const kind of ['today','week']) await assert.rejects(upstream(kind,{server,accountId:42}))
      assert.equal(seen.length,1)
    }
    for (const status of [301,403,404]) {
      global.fetch = async ()=>new Response(null,{status})
      await assert.rejects(profile(42,'asia'),err=>err.allowFallback===false)
    }
    global.fetch = async ()=>{throw new TypeError('network unreachable')}
    await assert.rejects(profile(42,'na'),err=>err.allowFallback===true)
    global.fetch = async ()=>new Response(null,{status:429})
    await assert.rejects(profile(42,'eu'),err=>err.allowFallback===false)
    global.fetch = async ()=>new Response(null,{status:503})
    await assert.rejects(profile(42,'eu'),err=>err.allowFallback===true)
  } finally {global.fetch=savedFetch}

  const db=initDb(':memory:')
  let hits=0
  const {batch,server}=service(db,async(kind,args)=>{
    assert.equal(kind,'profile')
    hits++
    return args.accountId===42?data:{userInfo:{accountId:args.accountId,isHidden:true}}
  })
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
  const fallback=service(fallbackDb,async (kind,args)=>{
    calls.push(kind)
    if (kind==='profile') throw Object.assign(new Error('503'),{allowFallback:true})
    if (args.accountId===42) return {userInfo:{accountId:42,isHidden:true}}
    const userInfo={accountId:args.accountId,source:'wg-'+args.server}
    if (kind==='summary') return {userInfo,battleTypeInfo:data.battleTypeInfo}
    if (args.accountId===45) throw new Error('模拟分舰失败')
    return {userInfo,shipInfo:data.shipInfo}
  })
  try {
    const one={...input,items:input.items.filter(item=>item.id===42)}
    const disabled={...one,items:['today','week'].map(kind=>({id:42,kind}))}
    assert.deepEqual(fallback.batch(disabled,'local'),{rows:[],pending:[],failed:[]})
    assert.deepEqual(calls,[])
    for (const region of ['cn','ru']) assert.equal(require('../server/wg').configured(region),false)
    fallback.batch(one,'local')
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(calls,['profile','summary'])
    assert.equal(fallback.batch(one,'local').rows[0].hidden,true)
    for (const id of [44,45]) {
      const request={...one,region:'na',items:one.items.map(item=>({...item,id}))}
      let result=fallback.batch(request,'local')
      // The real queue schedules at most four starts per second.
      for (let n=0;n<60 && result.pending.length;n++) {
        await new Promise(resolve=>setTimeout(resolve,50))
        result=fallback.batch(request,'local')
      }
      assert.deepEqual(result.pending,[])
      if (id===44) {
        assert.equal(result.rows.length,2)
        assert.equal(result.rows[0].at,result.rows[1].at)
        assert.ok(result.rows.every(r=>r.body.userInfo.source==='wg-na'))
      } else {
        assert.equal(result.rows.length,0)
        assert.equal(result.failed.length,2)
      }
    }
  } finally {
    fallback.server.close()
    fallbackDb.close()
    if(originalId===undefined) delete process.env.WG_APPLICATION_ID
    else process.env.WG_APPLICATION_ID=originalId
  }
}

function healthChecks() {
  const vm=require('node:vm')
  const script=fs.readFileSync(path.join(__dirname,'../src/renderer/live/health.js'),'utf8')
  const {shipHealth,teamHealth}=vm.runInNewContext(script+'\n;({shipHealth,teamHealth})')
  const roster=[{hp:20000,maxHp:40000,stats:{hidden:true}},
    {hp:40000,maxHp:80000,hpState:'sunk'},
    {hp:5000,maxHp:10000,hpState:'last',bot:true},
    {maxHp:20000,hpState:'initial'}, {maxHp:0}]
  const total=teamHealth(roster)
  assert.equal(total.hp,45000)
  assert.equal(total.maxHp,150000)
  assert.equal(total.missing,1)
  assert.equal(total.last,1)
  assert.equal(total.initial,1)
  assert.equal(shipHealth(roster[1]).hp,0)
  assert.equal(shipHealth({hp:15000,maxHp:12000}).hp,12000)
  assert.equal(shipHealth({hp:-1,maxHp:12000}),null)
  assert.equal(teamHealth([]).maxHp,0)
}

function markerChecks() {
  const vm = require('node:vm')
  const source = fs.readFileSync(path.join(__dirname,'../src/renderer/live/badges.js'),'utf8')
  const {teamMarkers} = vm.runInNewContext(source+'\n;({teamMarkers})')
  const player=(division,battle,pr)=>({division,stats:{summary:{battle,pr}}})
  const roster=[player('9007199254740993',100,2100),player('9007199254740993',100,749),
    player('9007199254740992',99,2500),player('0',100,750),player('0',100,2099)]
  roster[1].stats.ship={battle:30,pr:2100}
  roster[2].stats.ship={battle:29,pr:2450}
  roster[3].stats.hidden=true
  roster[0].stats.summary.win=60
  roster[1].stats.summary.win=0
  roster[2].stats.summary.win=45
  roster[3].stats.summary.win=90
  const unknown=player('0',400,null)
  unknown.stats.summary.win=55
  const bot=player('0',300,3000)
  bot.bot=true
  const {averages}=teamMarkers([...roster,unknown,bot,player('0',3,0)])
  assert.equal(averages.win,'40.00%')
  assert.equal(averages.winCount,4)
  assert.equal(averages.pr,'1490')
  assert.equal(averages.prCount,5)
  assert.equal(teamMarkers([bot,roster[3]]).averages.win,'—')
  assert.equal(teamMarkers([]).averages.pr,'—')
  const {badges}=teamMarkers(roster)
  const labels=i=>Array.from(badges.get(roster[i]),t=>t.label)
  assert.deepEqual(labels(0),['队A','大佬'])
  assert.deepEqual(labels(1),['队A','偏弱','单舰强'])
  for (const i of [2,3,4]) assert.deepEqual(labels(i),[])
  const second=[player('75',20,0),player('75',20,0)]
  const group=teamMarkers([...roster,...second])
  assert.equal(group.badges.get(second[0])[0].label,'队B')
}

async function test() {
  healthChecks()
  markerChecks()
  await vortexChecks()
  await euChecks()
  await retryChecks()
  const dir = fs.mkdtempSync(path.join(process.cwd(),'live-check-'))
  const cache = openCache(dir)
  const db = initDb(':memory:')
  let privateHits=0
  let hits=0
  const stats = {battleInfo:{battle:79,wins:39},avgInfo:{win:49.37,damage:67012},
    totals:{battles:79,wins:39,damage_dealt:5293948,frags:61}}
  const info = {prInfo:{value:1321,color:'#008000'},shipInfo:stats}
  const data = {userInfo:{accountId:12,source:'vortex-eu'},battleTypeInfo:{PVP:info},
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
      return {userInfo:{accountId:73,isHidden:true}}
    }
    hits++
    return data
  })
  const client = createClient(cache,randomUUID())
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url = 'http://127.0.0.1:'+server.address().port
    await require('../server/reference').refreshReference(db,async kind=>kind==='baseline'
      ? {15:{shipId:15,damage:30000,frags:0.8,wins:60}}
      : [{value:0,color:'#000000'},{value:750,color:'#008000'}])
    for (const region of require('../src/live/stats').regions) {
      const table=await (await fetch(url+'/pr?region='+region)).json()
      assert.equal(table.data.region,region)
      assert.equal(table.key,'pr:'+region)
      assert.equal(table.data.ships[0].frags,0.8)
      assert.equal(table.data.ships[0].wins,60)
    }
    const euBefore=await (await fetch(url+'/pr?region=eu')).json()
    await assert.rejects(require('../server/reference').refreshReference(db,async (kind,args)=>{
      if (kind==='colors') return [{value:0,color:'#000000'},{value:750,color:'#008000'}]
      if (args.server==='eu') return {}
      return {15:{shipId:15,damage:31000,frags:0.8,wins:60}}
    }),/eu/)
    assert.deepEqual(await (await fetch(url+'/pr?region=eu')).json(),euBefore)
    assert.deepEqual(await (await fetch(url+'/pr?region=eu&version='+euBefore.at)).json(),{at:euBefore.at})
    assert.equal((await (await fetch(url+'/pr?region=asia')).json()).data.ships[0].damage,31000)
    const account = 12
    const match = () => ({region:'eu',players:[{account,shipId:15}]})
    assert.ok(!current({at:0},fresh))
    assert.ok(visible({at:0},usable))
    assert.ok(!visible({at:0},usable+1))
    await sync()
    const version = db.prepare("SELECT stamp FROM cache WHERE k='version:eu'").get().stamp
    const refRow = JSON.parse(db.prepare("SELECT body FROM cache WHERE k='pr:eu'").get().body)
    await cache.write([refRow])
    // A fresh pre-migration cache must not suppress a new profile query.
    const legacy={key:key('eu',account,'summary'),at:Date.now(),body:{userInfo:{accountId:account},battleTypeInfo:data.battleTypeInfo}}
    await cache.write([legacy])
    db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(legacy.key,legacy.at,JSON.stringify(legacy))
    const oldMatch=match()
    await client.query(oldMatch,{url:'',columns:['today','week']},()=>{})
    assert.equal(oldMatch.players[0].stats.summary,undefined)
    const a=match()
    const b=match()
    const second=createClient(cache,randomUUID())
    await Promise.all([client.query(a,{url,columns:[]},()=>{}),second.query(b,{url,columns:[]},()=>{})])
    second.stop()
    assert.equal(hits,1)
    assert.equal(a.players[0].stats.summary.pr,2489)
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
    assert.deepEqual(batchPlan(c.players,map,'eu'),[])
    c.players[0].shipId=17
    const miss=[{id:account,kind:'ships',at:map.get(key('eu',account,'ships')).at,shipId:17}]
    assert.deepEqual(batchPlan(c.players,map,'eu'),miss)
    map.get(key('eu',account,'ships')).body.userInfo.source='wg-eu'
    assert.deepEqual(batchPlan(c.players,map,'eu'),miss)
    // A full-list miss must refresh once per encounter and never create a negative entry.
    const fast = createClient(cache,randomUUID(),async()=>new Promise(resolve=>setImmediate(resolve)))
    const query = players=>fast.query({region:'eu',players},{url,ranks:false},()=>{})
    const before=hits
    await query(c.players)
    assert.equal(hits,before+1)
    assert.equal(c.players[0].stats.ship,null)
    await query(c.players)
    assert.equal(hits,before+2)
    await query(match().players)
    assert.equal(hits,before+2)
    fast.stop()
    await cache.write([{key:'stat:eu:1:summary',at:1,body:{}}])
    assert.equal(await cache.clean(),1)
    assert.equal((await cache.read(['rank:eu'])).length,1)
    await assert.rejects(upstream('today',{server:'asia',accountId:74}),/未启用/)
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
    await privacyChecks(cache,data)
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
