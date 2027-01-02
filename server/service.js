const http = require('node:http')
const { createHash } = require('node:crypto')
const { gzipSync } = require('node:zlib')
const { regions, key, privacy, current, visible, direct, findShip } = require('../src/live/stats')
const { queue } = require('./queue')
const { configured } = require('./wg')
const { syncRanks } = require('./sync')

function service(db, upstream) {
  const flightKey = (region,id) => key(region,id,'profile')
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
  function request(region, account, client, session, verify=false) {
    const k = flightKey(region,account)
    // Coalesce summary and ships even when only one section has expired.
    if (flights.has(k)) {
      flights.get(k).set(client,session)
      return
    }
    const listeners = new Map([[client,session]])
    flights.set(k,listeners)
    const flag = privacy(region,account)
    const obsolete = () => !Array.from(listeners).some(([id,s]) => sessions.get(id)?.session===s)
    const args = {server:region, accountId:account} // Both providers use the same realm.
    const initial = get(flag)
    verify = verify || !!initial?.hidden
    function publish(data) {
      const latest = get(flag)
      if (latest?.hidden && latest.at!==initial?.at) return
      const at = Math.max(Date.now(),(latest?.at||0)+1)
      if (String(data?.userInfo?.accountId)!==String(account)) throw new Error('账号不符')
      if (data?.userInfo?.isHidden === true || data?.userInfo?.hidden === true) {
        db.exec('BEGIN')
        try {
          db.prepare("DELETE FROM cache WHERE k LIKE ?").run(key(region,account,'%'))
          save({key:flag,at,hidden:true})
          db.exec('COMMIT')
        } catch (err) { db.exec('ROLLBACK'); throw err }
        return
      }
      if (!direct({body:data},region)) throw new Error('数据来源不符')
      if (!data.battleTypeInfo || !Array.isArray(data.shipInfo)) throw new Error('档案缺少战绩')
      const {userInfo,battleTypeInfo,shipInfo} = data
      db.exec('BEGIN')
      try {
        save({key:key(region,account,'summary'),at,body:{userInfo,battleTypeInfo}})
        save({key:key(region,account,'ships'),at,body:{userInfo,shipInfo}})
        save({key:flag,at,hidden:false})
        db.exec('COMMIT')
      } catch (err) { db.exec('ROLLBACK'); throw err }
    }
    async function load() {
      if (verify) {
        const status=await schedule(k,0,()=>upstream('privacy',args),obsolete)
        const user=status?.userInfo
        if (String(user?.accountId)!==String(account)) throw new Error('隐私核对账号不符')
        if (user.isHidden===true) return status
        if (user.isHidden!==false || obsolete()) throw new Error('未确认公开')
        // A failed refresh must not clear privacy or switch providers.
        return schedule(k+':public',0,()=>upstream('profile',args),obsolete)
      }
      return schedule(k,0,()=>upstream('profile',args),obsolete)
    }
    load().catch(async err=>{
      if (verify || !configured(region) || obsolete() || !err.allowFallback) throw err
      // Publish a single snapshot only after both fallback calls succeed.
      const summary = await schedule(k+':summary',0,()=>upstream('summary',args),obsolete)
      if (summary.userInfo?.isHidden || obsolete()) return summary
      const ships = await schedule(k+':ships',1,()=>upstream('ships',args),obsolete)
      if (ships.userInfo?.isHidden) return ships
      if (ships.userInfo?.accountId!==summary.userInfo?.accountId ||
          ships.userInfo?.source!==summary.userInfo?.source) throw new Error('备用战绩来源不一致')
      return {...summary,shipInfo:ships.shipInfo}
    }).then(data=>{
      if (!data || obsolete()) return
      publish(data)
      // A poll may consume the new snapshot once even when the ship is still absent.
      for (const [id,s] of listeners) {
        const owner=sessions.get(id)
        if (owner?.session===s) owner.refreshed.add(k)
      }
    }).catch(err=>{
      if (!obsolete()) {
        failures.set(k,Date.now()+60000)
        console.warn('profile',err.message)
      }
    }).finally(()=>flights.delete(k))
  }

  function batch(input,ip) {
    const {region, client, session, items} = input
    if (!regions.includes(region) || !/^[a-f0-9-]{36}$/.test(client) || !/^[a-f0-9-]{36}$/.test(session) ||
      !Array.isArray(items) || items.length>96 || items.some(x=>!Number.isSafeInteger(x.id)||x.id<=0||
      (x.shipId!=null && (!Number.isSafeInteger(x.shipId)||x.shipId<=0||x.kind!=='ships')) ||
      (x.privacyAt!=null && (!Number.isSafeInteger(x.privacyAt)||x.privacyAt<0||x.kind!=='summary')) ||
      !['summary','ships','today','week','check'].includes(x.kind))) throw new Error('无效查询')
    const prev = sessions.get(client)
    const seen = prev?.session===session ? prev.seen : new Set()
    const cost = new Set(items.map(x=>x.id).filter(id=>!seen.has(id)))
    budget(client,cost.size+0.1,100)
    budget(ip,cost.size+0.1,1000)
    cost.forEach(id=>seen.add(id))
    const refreshed = prev?.session===session ? prev.refreshed : new Set()
    sessions.set(client,{session,seen,refreshed,at:Date.now()})
    const rows = new Map(), pending=[], failed=[]
    const privateAccounts = new Set()
    for (const {id,kind,at,shipId,privacyAt} of items) {
      // Ignore retired columns even for an expired privacy marker.
      if (kind==='today' || kind==='week') continue
      if (privateAccounts.has(id)) continue
      const flag = get(privacy(region,id))
      const job = flightKey(region,id)
      const k = key(region,id,flag?.hidden?'summary':kind==='check'?'ships':kind)
      const verify = flag?.hidden || privacyAt!=null
      if (flag?.hidden) {
        privateAccounts.add(id)
        rows.set(flag.key,flag)
        if (current(flag)) continue
      } else if (privacyAt!=null) {
        // Release the desktop mask only together with both new public sections.
        if (flag?.hidden===false && flag.at>privacyAt && current(flag)) {
          const summary=get(key(region,id,'summary')), ships=get(key(region,id,'ships'))
          if ([summary,ships].every(row=>direct(row,region) && row.at===flag.at)) {
            for (const row of [flag,summary,ships]) rows.set(row.key,row)
            continue
          }
        }
      } else {
        const cached = get(k)
        const row = direct(cached,region) ? cached : null
        if (visible(row) && row.at>Number(at||0)) rows.set(k,row)
        const missing = kind==='ships' && shipId && visible(row) && !findShip(row,shipId)
        if (current(row) && (!missing || refreshed.has(job))) continue
      }
      if (failures.get(job)>Date.now() || (flights.size>=1500 && !flights.has(job))) {
        failed.push(k)
        continue
      }
      request(region,id,client,session,verify)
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
        const table=get('pr:'+region)
        if (table?.data?.region!==region) return send({error:'暂无该服基准'},503)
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
