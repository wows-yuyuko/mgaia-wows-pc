const { regions, current, key, privacy, project, usable, fresh } = require('./stats')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')

function batchPlan(players, rows, region, periods, now=Date.now()) {
  const items = []
  const seen = new Set()
  for (const kind of ['summary','ships',...periods]) {
    for (const p of players) {
      if (!p.account || p.bot || seen.has(kind+':'+p.account)) continue
      const id = p.account
      seen.add(kind+':'+id)
      const flag = rows.get(privacy(region,id))
      if (flag?.hidden && (kind!=='summary'||current(flag,now))) continue
      const row = rows.get(key(region,id,kind))
      if (!current(row,now)) items.push({id,kind,at:row?.at||0})
      else if (kind==='ships' && row.body.userInfo?.source!=='vortex-eu' && !row.body.shipInfo.some(s=>Number(s.shipInfo.shipId)===p.shipId))
        items.push({id,kind:'check',at:row.at})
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
    const periods = region==='eu' ? [] : ['today','week'].filter(k=>settings.columns.includes(k))
    const keys = players.filter(p=>p.account&&!p.bot).flatMap(p=>
      ['privacy','summary','ships',...periods].map(k=>key(region,p.account,k)))
    const refKey = 'pr:asia'
    const cached = await db.read([...keys,refKey])
    if (signal.aborted) return
    for (const row of cached) rows.set(row.key,row)
    const table = rows.get(refKey)
    if (table && references.get(region)?.at!==table.at) {
      try { references.set(region,{at:table.at,ref:normalize('asia',table.data)}) }
      catch { references.delete(region) }
    }
    const render = () => {
      if (signal.aborted) return
      for (const p of players) {
        p.stats = project({...p,region},rows,Date.now(),references.get(region)?.ref)
        for (const kind of periods) {
          const row = rows.get(key(region,p.account,kind))
          if (!p.stats.hidden && row && Date.now()-row.at<=usable) {
            const {metrics} = require('./stats')
            const body = row.body
            p.stats.summary ??= {}
            p.stats.ship ??= {}
            p.stats.summary[kind] = metrics((body.battleTypeInfo||body.battleTypeInfoList)?.PVP,true)?.win
            const ship = body.shipInfoBattleList?.find(s=>Number(s.shipInfo?.shipId)===p.shipId)
            p.stats.ship[kind] = metrics(ship?.typeInfo?.PVP,true)?.win
          }
        }
      }
      emit()
    }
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
        const ref=normalize('asia',result.data)
        await db.write([{key:refKey,at:result.at,data:result.data}])
        if (signal.aborted) return
        lastCheck.set(region,Date.now())
        references.set(region,{at:result.at,ref})
        render()
      }).catch(()=>{ /* Keep the last validated Asia table for offline use. */ })
    }
    rank(region,url,signal,board=>{
      if (signal.aborted) return
      for (const p of players) p.ranks = board.accounts.get(p.account)||[]
      battle.rankTime = board.version
      emit()
    }).catch(()=>{if (!signal.aborted) { battle.rankWarning='榜单暂未更新'; emit() }})
    let items = batchPlan(players,rows,region,periods)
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
        if (rows.get(privacy(region,item.id))?.hidden && item.kind!=='summary') {
          remaining.delete(k)
        } else if (retry?.count>2) {
          exhausted.add(k)
          remaining.delete(k)
        } else if (retry?.due>now) {
          wake = Math.min(wake,retry.due)
        } else items.push(item)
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
        const changes = []
        for (const row of response.rows) {
          if (!keys.includes(row.key)||!Number.isSafeInteger(row.at)) throw new Error('数据格式异常')
          if (row.hidden) {
            const prefix = row.key.slice(0,row.key.lastIndexOf(':')+1)
            for (const kind of ['summary','ships','today','week']) {
              const k = prefix+kind
              rows.delete(k)
              changes.push({key:k,at:row.at,hidden:true})
            }
          }
          if (row.at>=(rows.get(row.key)?.at||0)) {
            rows.set(row.key,row)
            changes.push(row)
          }
        }
        if (changes.length) await db.write(changes)
        if (signal.aborted) return

        const pending = new Set(response.pending)
        const failed = new Set(response.failed)
        for (const item of items) {
          const k = idOf(item)
          if (rows.get(privacy(region,item.id))?.hidden || (!failed.has(k) && !pending.has(k))) {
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
