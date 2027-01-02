const { regions, current, key, privacy, project, direct, fresh, visible, findShip } = require('./stats')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')

// Apply account visibility before any detail, independent of response ordering.
function mergeRecords(rows,incoming) {
  const changes=[]
  for (const row of incoming) {
    if (!row.key.endsWith(':privacy')) continue
    const prior=rows.get(row.key)
    if (prior && (prior.at>row.at || (prior.at===row.at && prior.hidden && !row.hidden))) continue
    const prefix=row.key.slice(0,-'privacy'.length)
    if (prior?.hidden && row.hidden===false && !['summary','ships'].every(kind=>
      incoming.some(r=>r.key===prefix+kind && r.at===row.at && r.body))) continue
    if (row.hidden || prior?.hidden) {
      for (const kind of ['summary','ships','today','week']) rows.delete(prefix+kind)
    }
    rows.set(row.key,row)
    changes.push(row)
  }
  for (const row of incoming) {
    if (row.key.endsWith(':privacy')) continue
    const flag=rows.get(row.key.slice(0,row.key.lastIndexOf(':')+1)+'privacy')
    if (flag?.hidden || row.at<(flag?.at||0) || row.at<(rows.get(row.key)?.at||0)) continue
    rows.set(row.key,row)
    changes.push(row)
  }
  return changes
}

function batchPlan(players, rows, region, now=Date.now()) {
  const items = []
  const seen = new Set()
  for (const kind of ['summary','ships']) {
    for (const p of players) {
      if (!p.account || p.bot || seen.has(kind+':'+p.account)) continue
      const id = p.account
      seen.add(kind+':'+id)
      const flag = rows.get(privacy(region,id))
      if (flag?.hidden) {
        if (kind==='summary' && !current(flag,now))
          items.push({id,kind,at:0,privacyAt:flag.at})
        continue
      }
      const row = rows.get(key(region,id,kind))
      const valid = visible(row,now)
      const missing = kind==='ships' && valid && !findShip(row,p.shipId)
      if (!current(row,now) || missing) {
        const item = {id,kind,at:valid?row.at:0}
        if (kind==='ships' && Number.isSafeInteger(p.shipId) && p.shipId>0) item.shipId=p.shipId
        items.push(item)
      }
    }
  }
  return items
}

async function api(url,body,signal) {
  const timeout = AbortSignal.timeout(body?22000:180000)
  const res = await fetch(url,{signal:AbortSignal.any([signal,timeout]),redirect:'error',
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  if (!res.ok) throw new Error('共享服务 HTTP '+res.status)
  return res.json()
}
function indexBoard(region,version,board) {
  if (!Array.isArray(board)||!board.length) throw new Error('榜单为空')
  const accounts = new Map()
  for (const row of board) {
    if (!Array.isArray(row)||row.length<8||!Number.isSafeInteger(row[0])||!Number.isSafeInteger(row[1])||!(row[2]>0))
      throw new Error('榜单格式异常')
    const [id,ship,rank,battles,win,damage,pr,name] = row
    if (!accounts.has(id)) accounts.set(id,[])
    accounts.get(id).push({ship,rank,battles,win,damage,pr,name})
  }
  return {region,version,accounts}
}
function createClient(db, client, wait = sleep, fetchBatch = api) {
  // Changing columns restarts the query but keeps each account's retry budget.
  const battles = new WeakMap()
  const boards = new Map()
  const {normalize} = require('./pr')
  const references = new Map()
  const lastCheck = new Map()
  const checked = new Map()
  const rows = new Map()
  let active
  let token
  function stop() {
    active?.abort()
    active = null
    rows.clear()
  }
  async function rank(region,url,signal,show) {
    if (!boards.has(region)) {
      const [saved] = await db.read(['rank:'+region])
      if (saved) boards.set(region,indexBoard(region,saved.at,saved.board))
    }
    const old = boards.get(region)
    if (old) show(old)
    const day = new Date().toDateString()
    if (!url || checked.get(region)===day) return
    const result = await api(url+'/ranks?region='+region+'&version='+(old?.version||0),null,signal)
    if (signal.aborted) return
    if (result.version !== old?.version) {
      if (result.region!==region || !(result.version>(old?.version||0))) throw new Error('榜单版本异常')
      const board = indexBoard(region,result.version,result.board)
      await db.write([{key:'rank:'+region,at:result.version,board:result.board}])
      boards.set(region,board)
      show(board)
    }
    checked.set(region,day)
  }
  async function query(battle,settings,emit) {
    stop()
    active = new AbortController()
    const signal = active.signal
    const {region,players} = battle
    if (!regions.includes(region)) return
    const url = settings.url
    if (!battles.has(battle)) battles.set(battle, new Map())
    const retries = battles.get(battle)
    const session = randomUUID()
    token = session
    const keys = players.filter(p=>p.account&&!p.bot).flatMap(p=>
      ['privacy','summary','ships'].map(k=>key(region,p.account,k)))
    const refKey = 'pr:'+region
    const cached = await db.read([...keys,refKey])
    if (signal.aborted) return
    for (const row of cached) {
      // Only reuse player snapshots whose provider matches this realm.
      if (row.key===refKey || row.key.endsWith(':privacy') || direct(row,region)) rows.set(row.key,row)
    }
    const table = rows.get(refKey)
    if (table && references.get(region)?.at!==table.at) {
      try { references.set(region,{at:table.at,ref:normalize(region,table.data)}) }
      catch { references.delete(region) }
    }
    const render = () => {
      if (signal.aborted) return
      for (const p of players) {
        p.stats = project({...p,region},rows,Date.now(),references.get(region)?.ref)
      }
      emit()
    }
    db.onRecords?.(changed=>{
      if (changed.every(row=>rows.get(row.key)===row)) return // own write
      if (!signal.aborted && mergeRecords(rows,changed.filter(row=>keys.includes(row.key))).length) render()
    },signal)
    for (const p of players) delete p.lookup
    render()
    const previous = references.get(region)
    if (url && Date.now()-(lastCheck.get(region)||0)>fresh) {
      api(url+'/pr?region='+region+'&version='+(previous?.at||0),null,signal).then(async result=>{
        if (signal.aborted) return
        if (previous && result.at===previous.at) {
          lastCheck.set(region,Date.now())
          return
        }
        if (!Number.isSafeInteger(result.at) || result.at<=(previous?.at||0)) throw new Error('PR 版本异常')
        const ref=normalize(region,result.data)
        await db.write([{key:refKey,at:result.at,data:result.data}])
        if (signal.aborted) return
        lastCheck.set(region,Date.now())
        references.set(region,{at:result.at,ref})
        render()
      }).catch(()=>{ /* Keep the last validated regional table for offline use. */ })
    }
    if (settings.ranks !== false) rank(region,url,signal,board=>{
      if (signal.aborted) return
      for (const p of players) p.ranks = board.accounts.get(p.account)||[]
      battle.rankTime = board.version
      emit()
    }).catch(()=>{if (!signal.aborted) { battle.rankWarning='榜单暂未更新'; emit() }})
    let items = batchPlan(players,rows,region)
    if (!url) {battle.network='仅本机 · 待配置共享服务';emit();return}

    const idOf = x => key(region,x.id,x.kind)
    const remaining = new Map(items.map(x=>[idOf(x),x]))
    const exhausted = new Set()
    function progress() {
      for (const p of players) {
        p.lookup = {}
        if (p.stats?.hidden) continue
        for (const kind of ['summary','ships']) {
          const k = key(region,p.account,kind)
          const field = kind==='summary'?'summary':'ship'
          if (exhausted.has(k)) p.lookup[field]='查询失败'
          else if (remaining.has(k)) {
            const retry = retries.get(k)
            p.lookup[field] = retry?.due>Date.now() ? '等待补查' : retry ? '补查中' : '查询中'
          }
        }
      }
    }
    function defer(k) {
      const count = (retries.get(k)?.count||0)+1
      if (count>2) {
        remaining.delete(k)
        exhausted.add(k)
      }
      const delay = count===1 ? 65000+Math.random()*10000 : 120000
      retries.set(k,{count,due:Date.now()+delay})
    }
    while (remaining.size && !signal.aborted && !battle.ended) {
      const now = Date.now()
      items = []
      let wake = Infinity
      for (const [k,item] of remaining) {
        const retry = retries.get(k)
        const marker=rows.get(privacy(region,item.id))
        if (marker?.hidden && (item.kind!=='summary' || current(marker,now))) {
          remaining.delete(k)
        } else if (retry?.count>2) {
          exhausted.add(k)
          remaining.delete(k)
        } else if (retry?.due>now) {
          wake = Math.min(wake,retry.due)
        } else items.push(marker?.hidden ? {id:item.id,kind:'summary',at:0,privacyAt:marker.at} : item)
      }
      if (!items.length) {
        battle.network = remaining.size ? '等待补查 '+remaining.size+' 项' :
          exhausted.size ? '部分查询暂不可用' : '查询完成'
        progress()
        emit()
        if (!remaining.size) break
        await wait(wake-now,undefined,{signal})
        continue
      }
      try {
        const response = await fetchBatch(url+'/battle',{client,session,region,items},signal)
        if (signal.aborted) return
        for (const row of response.rows) {
          if (!keys.includes(row.key)||!Number.isSafeInteger(row.at)) throw new Error('数据格式异常')
          if (row.key.endsWith(':privacy') ? typeof row.hidden!=='boolean' : !direct(row,region))
            throw new Error('缓存服务器战绩来源不匹配')
        }
        const changes = mergeRecords(rows,response.rows)
        if (changes.length) await db.write(changes)
        if (signal.aborted) return

        const pending = new Set(response.pending)
        const failed = new Set(response.failed)
        for (const item of items) {
          const k = idOf(item)
          const flag=rows.get(privacy(region,item.id))
          if (flag?.hidden) {
            remaining.delete(k)
            exhausted.delete(k)
            retries.delete(k)
            const summary=key(region,item.id,'summary')
            if (!current(flag) && pending.has(summary)) {
              remaining.set(summary,{id:item.id,kind:'summary',at:0,privacyAt:flag.at})
            }
          } else if (!failed.has(k) && !pending.has(k)) {
            remaining.delete(k)
            retries.delete(k)
          } else if (failed.has(k)) {
            defer(k)
          }
        }
        battle.network = pending.size?'待查询 '+pending.size+' 项':remaining.size?
          '等待补查 '+remaining.size+' 项':exhausted.size?'部分查询暂不可用':'查询完成'
        progress()
        render()
      } catch (err) {
        if (signal.aborted) return
        for (const item of items) defer(idOf(item))
        battle.network=remaining.size?'共享服务暂不可用 · 等待补查':'部分查询暂不可用'
        progress()
        emit()
      }
      // Poll only jobs still running. Cooldowns must never stall other players.
      if (items.some(x=>remaining.has(idOf(x)) && (retries.get(idOf(x))?.due||0)<=Date.now())) {
        await wait(1700,undefined,{signal})
      }
    }
  }
  return {query,stop}
}
module.exports = {createClient,batchPlan,indexBoard}
