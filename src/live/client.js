const { regions, current, key, privacy, project, usable } = require('./stats')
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
      else if (kind==='ships' && !row.body.shipInfo.some(s=>Number(s.shipInfo.shipId)===p.shipId))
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
function createClient(db, client) {
  const boards = new Map()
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
    const session = randomUUID()
    token = session
    const periods = ['today','week'].filter(k=>settings.columns.includes(k))
    const keys = players.filter(p=>p.account&&!p.bot).flatMap(p=>
      ['privacy','summary','ships',...periods].map(k=>key(region,p.account,k)))
    const cached = await db.read(keys)
    if (signal.aborted) return
    for (const row of cached) rows.set(row.key,row)
    const render = () => {
      if (signal.aborted) return
      for (const p of players) {
        p.stats = project({...p,region},rows)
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
    render()
    rank(region,url,signal,board=>{
      if (signal.aborted) return
      for (const p of players) p.ranks = board.accounts.get(p.account)||[]
      battle.rankTime = board.version
      emit()
    }).catch(()=>{if (!signal.aborted) { battle.rankWarning='榜单暂未更新'; emit() }})
    let items = batchPlan(players,rows,region,periods)
    if (!url) {battle.network='仅本机 · 待配置共享服务';emit();return}
    let failures=0
    let errors=0
    while (items.length && !signal.aborted) {
      try {
        const response = await api(url+'/battle',{client,session,region,items},signal)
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
        failures=0
        errors+=response.failed.length
        const pending = new Set(response.pending)
        items = items.filter(x=>pending.has(key(region,x.id,x.kind)))
        battle.network = items.length?'待查询 '+items.length+' 项':errors?'部分查询暂不可用':'查询完成'
        render()
      } catch (err) {
        if (signal.aborted) return
        battle.network='共享服务暂不可用 · 正在重连'
        emit()
        failures++
      }
      if (items.length) await sleep(failures?Math.min(60000,2000*2**failures)+Math.random()*1000:1700,undefined,{signal})
    }
  }
  return {query,stop}
}
module.exports = {createClient,batchPlan,indexBoard}
