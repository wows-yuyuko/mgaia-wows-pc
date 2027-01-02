const http = require('node:http')
const { createHash } = require('node:crypto')
const { gzipSync } = require('node:zlib')
const { regions, key, privacy, current, visible, direct } = require('../src/live/stats')
const { queue } = require('./queue')
const { syncRanks } = require('./sync')

function service(db, upstream, {vortexEU=true}={}) {
  const combined = (region,kind) => vortexEU && region==='eu' && ['summary','ships'].includes(kind)
  const flightKey = (region,id,kind) => key(region,id,combined(region,kind)?'profile':kind)
  const schedule = queue()
  const flights = new Map()
  const sessions = new Map()
  const failures = new Map()
  const limits = new Map()
  const read = db.prepare('SELECT body FROM cache WHERE k=?')
  const put = db.prepare('INSERT OR REPLACE INTO cache(k,stamp,body) VALUES(?,?,?)')
  const get = k => JSON.parse(read.get(k)?.body || 'null')
  const save = row => put.run(row.key,row.at,JSON.stringify(row))
  function budget(id, cost, max) {
    const now = Date.now()
    const bucket = limits.get(id) || { at:now, tokens:max }
    bucket.tokens = Math.min(max,bucket.tokens + (now-bucket.at)*max/60000)
    bucket.at = now
    limits.set(id,bucket)
    if (bucket.tokens < cost) throw Object.assign(new Error('请求过多'),{status:429})
    bucket.tokens -= cost
  }
  function request(region, account, kind, client, session) {
    const k = flightKey(region,account,kind)
    if (combined(region,kind)) kind='profile'
    if (flights.has(k)) {
      flights.get(k).set(client,session)
      return
    }
    const listeners = new Map([[client,session]])
    flights.set(k,listeners)
    const flag = privacy(region,account)
    const obsolete = () => !Array.from(listeners).some(([id,s]) => sessions.get(id)?.session===s)
    async function load(kind) {
      if (current(get(flag)) && get(flag).hidden) return
      const started = Date.now()
      const data = await upstream(kind, {server:region, accountId:account})
      if (get(flag)?.at >= started && get(flag).hidden) return
      const at = Date.now()
      if (data?.userInfo?.isHidden === true || data?.userInfo?.hidden === true) {
        db.exec('BEGIN')
        try {
          db.prepare("DELETE FROM cache WHERE k LIKE ?").run(key(region,account,'%'))
          save({key:flag,at,hidden:true})
          db.exec('COMMIT')
        } catch (err) { db.exec('ROLLBACK'); throw err }
        return
      }
      if (!data || (kind==='summary' && !data.battleTypeInfo) ||
        (kind==='ships' && !Array.isArray(data.shipInfo))) throw new Error('接口缺少战绩')
      if (data.userInfo?.accountId && String(data.userInfo.accountId)!==String(account)) throw new Error('账号不符')
      if (kind==='profile') {
        if (!data.battleTypeInfo || !Array.isArray(data.shipInfo)) throw new Error('档案缺少战绩')
        const {userInfo,battleTypeInfo,shipInfo} = data
        db.exec('BEGIN')
        try {
          save({key:key(region,account,'summary'),at,body:{userInfo,battleTypeInfo}})
          save({key:key(region,account,'ships'),at,body:{userInfo,shipInfo}})
          save({key:flag,at,hidden:false})
          db.exec('COMMIT')
        } catch (err) { db.exec('ROLLBACK'); throw err }
        return
      }
      save({key:key(region,account,kind),at,body:data})
      if (kind==='summary') save({key:flag,at,hidden:false})
    }
    const priority = kind==='ships'?1:['profile','summary'].includes(kind)?0:2
    schedule(k,priority,()=>load(kind),obsolete).catch(async err=>{
      if (kind!=='profile' || !process.env.WG_APPLICATION_ID || obsolete() || !err.allowFallback) throw err
      // Schedule each fallback separately so all HTTP requests count against the shared budget.
      await schedule(k+':summary',0,()=>load('summary'),obsolete)
      if (!get(flag)?.hidden) await schedule(k+':ships',1,()=>load('ships'),obsolete)
    }).catch(err=>{
      if (!obsolete()) {
        failures.set(k,Date.now()+60000)
        console.warn(kind,err.message)
      }
    }).finally(()=>flights.delete(k))
  }

  function batch(input,ip) {
    const {region, client, session, items} = input
    if (!regions.includes(region) || !/^[a-f0-9-]{36}$/.test(client) || !/^[a-f0-9-]{36}$/.test(session) ||
      !Array.isArray(items) || items.length>96 || items.some(x=>!Number.isSafeInteger(x.id)||x.id<=0||
      !['summary','ships','today','week','check'].includes(x.kind))) throw new Error('无效查询')
    const prev = sessions.get(client)
    const seen = prev?.session===session ? prev.seen : new Set()
    const cost = new Set(items.map(x=>x.id).filter(id=>!seen.has(id)))
    budget(client,cost.size+0.1,100)
    budget(ip,cost.size+0.1,1000)
    cost.forEach(id=>seen.add(id))
    sessions.set(client,{session,seen,at:Date.now()})
    const rows = new Map(), pending=[], failed=[]
    for (const {id,kind,at} of items) {
      const hidden = get(privacy(region,id))
      if (hidden?.hidden) {
        rows.set(hidden.key,hidden)
        if (!current(hidden) && kind!=='check' && !(failures.get(flightKey(region,id,'summary'))>Date.now()))
          request(region,id,'summary',client,session)
        continue
      }
      const k = key(region,id,kind==='check'?'ships':kind)
      // The public profile only includes cumulative statistics.
      if (region==='eu' && vortexEU && ['today','week'].includes(kind)) continue
      const cached = get(k)
      const row = combined(region,kind) && !direct(cached) ? null : cached
      const job = flightKey(region,id,kind==='check'?'ships':kind)
      if (visible(row) && row.at>Number(at||0)) rows.set(k,row)
      if ((kind==='check' && row)||current(row)) continue
      if (failures.get(job)>Date.now()) { failed.push(k); continue }
      if (flights.size>=1500 && !flights.has(job)) { failed.push(k); continue }
      request(region,id,kind,client,session)
      pending.push(k)
    }
    return {rows:[...rows.values()],pending,failed}
  }
  const timer = setInterval(()=>{
    for (const map of [limits,sessions]) for (const [k,v] of map) if (Date.now()-v.at>3600000) map.delete(k)
    for (const [k,v] of failures) if (v<Date.now()) failures.delete(k)
  },60000)
  const server = http.createServer(async(req,res)=>{
    function send(data,status=200) {
      const bytes = Buffer.from(JSON.stringify(data))
      const gz = bytes.length>4096 && /gzip/.test(req.headers['accept-encoding']||'')
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...(gz?{'Content-Encoding':'gzip'}:{})})
      res.end(gz?gzipSync(bytes):bytes)
    }
    try {
      const ip = req.socket.remoteAddress
      budget('http:'+ip,1,900)
      const url = new URL(req.url,'http://localhost')
      const region = url.searchParams.get('region')
      if (req.method==='GET' && regions.includes(region) && url.pathname==='/pr') {
        const table=get('pr:asia')
        if (!table) return send({error:'暂无亚服基准'},503)
        if (Number(url.searchParams.get('version'))===table.at) return send({at:table.at})
        return send(table)
      }
      if (req.method==='GET' && regions.includes(region) && url.pathname==='/ranks') {
        const version = get('version:'+region)?.at
        if (!version) return send({error:'等待首次同步'},503)
        if (Number(url.searchParams.get('version'))===version) return send({version})
        const packed = db.prepare('SELECT body FROM cache WHERE k=?').get('board:'+region).body
        res.writeHead(200,{'Content-Type':'application/json','Content-Encoding':'gzip'})
        return res.end(packed)
      }
      if (req.method!=='POST'||url.pathname!=='/battle') return send({},404)
      let raw=''
      req.setEncoding('utf8')
      for await (const part of req) {
        raw+=part
        if (raw.length>32768) throw new Error('请求过大')
      }
      send(batch(JSON.parse(raw),ip))
    } catch (e) { send({error:e.message},e.status||400) }
  })
  server.on('close',()=>clearInterval(timer))
  return {server,batch,sync:()=>syncRanks(db,upstream,schedule)}
}
module.exports = {service}
