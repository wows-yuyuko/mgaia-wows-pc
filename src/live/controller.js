const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { openCache } = require('./sqlite')
const { createClient } = require('./client')
const { snapshot, settlement } = require('./battle')
const { regions } = require('./stats')
const { refresh } = require('../replay/game-data')
const { root } = require('../replay/runtime')
const columns = ['battle','win','damage','pr','observed','frags','xp','scoutingDamage','planesKilled']
const defaults = { enabled:true, region:'', columns:columns.slice(0,5) }
function configDir() {
  const games = [process.env.WOWS_GAME_DIR,'D:/games/World_of_Warships','C:/Games/World_of_Warships',
    'C:/Program Files (x86)/Steam/steamapps/common/World of Warships']
  const game = games.find(s=>s && fs.existsSync(path.join(s,'replays')))
  return game?path.join(game,'replays'):''
}
function endpoint(value) {
  if (!value) return ''
  const u = new URL(value)
  if ((u.protocol!=='https:' && !(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname))) ||
    u.username || u.password || u.search || u.hash) throw new Error('请填写 HTTPS 共享服务地址')
  return u.href.replace(/\/+$/,'')
}

function createLive(home, archive, notify) {
  const settingsFile = path.join(home,'live-settings.json')
  const db = openCache(home)
  let saved = {}
  try { saved = JSON.parse(fs.readFileSync(settingsFile,'utf8')) } catch {}
  const settings = { ...defaults,folder:configDir(),client:randomUUID(),...saved }
  const selected = columns.filter(k=>Array.isArray(saved.columns) && saved.columns.includes(k))
  settings.columns = selected.length || saved.columns?.length===0 ? selected : defaults.columns
  const client = createClient(db,settings.client)
  // 回放和实时对局共用 SQLite，但分别管理查询和取消。
  settings.replayClient ||= randomUUID()
  const replayClient = createClient(db,settings.replayClient)
  const scratch = fs.mkdtempSync(path.join(home,'live-'))
  let url = ''
  try { url = endpoint(process.env.WOWS_LIVE_URL || JSON.parse(fs.readFileSync(path.join(root,'live-service.json'),'utf8')).url) } catch {}
  let battle, busy=false, closed=false, generation=0, lastRead=0
  let status='等待新对局'
  function state() {
    const {client:ignored,replayClient:ignoredReplay,...options} = settings
    return { options, status, connected:!!url, battle:battle && {
      id:battle.id, map:battle.meta.mapName, region:battle.region, detected:battle.detected,
      network:battle.network, players:battle.players, rankTime:battle.rankTime, rankWarning:battle.rankWarning,
      ended:battle.ended, finished:battle.finished, updated:battle.updated
    }}
  }
  function emit() { if (!closed) notify(state()) }
  function save() { fs.writeFileSync(settingsFile,JSON.stringify(settings,null,2)) }
  save()
  function lookup() {
    const match = battle
    if (!match || !settings.enabled) return
    match.network=match.region?'查询本机缓存':'请在战绩页选择区服'
    client.query(match,{...settings,url},()=>{if (battle===match) emit()}).catch(err=>{
      if (battle===match && err.name!=='AbortError') {match.network='战绩缓存读取失败：'+err.message;emit()}
    })
  }
  function reset() {
    generation++
    client.stop()
    battle=null
    lastRead=0
  }
  function configure(input) {
    const regionChange = input.region!==undefined && regions.includes(input.region)
    if (regionChange) settings.region=input.region
    if (typeof input.enabled==='boolean') settings.enabled=input.enabled
    if (Array.isArray(input.columns)) settings.columns=columns.filter(k=>input.columns.includes(k))
    if (input.folder) {
      reset()
      settings.folder=input.folder
      refresh(archive,path.join(input.folder,'temp.wowsreplay')).catch(()=>{})
    }
    if (!settings.enabled) {reset();status='自动查询已关闭'}
    else if (battle) {
      if (regionChange) {
        battle.region=settings.region
        battle.manual=true
        delete battle.rankTime
        for (const p of battle.players) {delete p.stats;delete p.ranks}
      }
      lookup()
    } else status='等待新对局'
    save()
    emit()
    return state()
  }
  async function scan() {
    if (closed||busy||!settings.enabled) return
    busy=true
    const folder = settings.folder
    try {
      if (!folder||!fs.existsSync(folder)) { status='请选择游戏 replays 目录'; return }
      const head = path.join(folder,'tempArenaInfo.json')
      const file = path.join(folder,'temp.wowsreplay')
      const info = fs.statSync(head,{throwIfNoEntry:false})
      const stat = fs.statSync(file,{throwIfNoEntry:false})
      if (!info || !stat?.size) {
        if (!battle) {status=stat?'等待双方名单':'等待新对局';return}
        if (battle.finished) return
        if (!battle.ended) {
          client.stop()
          battle.ended=Date.now()
          status='等待结算战报'
          let missing=0
          for (const player of battle.players) {
            for (const kind of Object.keys(player.lookup||{})) {
              if (player.lookup[kind]!=='查询失败') player.lookup[kind]='本局未查到'
              missing++
            }
          }
          battle.network=missing ? '本局未查到 '+missing+' 项' : ''
          emit()
        }
        if (Date.now()-battle.ended>120000) {battle.finished=true;status='未收到结算 · 保留已观测值';return}
        const current=battle
        const files = fs.readdirSync(folder).filter(n=>/\.wowsreplay$/i.test(n) && !/^temp\./i.test(n))
          .map(n=>path.join(folder,n)).filter(n=>fs.statSync(n).mtimeMs>=current.started-5000)
        const replay = files.find(n=>!current.tried.has(n))
        if (replay) {
          const size = fs.statSync(replay).size
          await new Promise(resolve=>setTimeout(resolve,900))
          if (current!==battle || size!==fs.statSync(replay).size) return
          if (await settlement(replay,current,archive,scratch) && current===battle) {
            current.finished=true
            status=current.players.some(p=>p.final!=null)?'已结算':'暂无结算数据'
          }
          current.tried.add(replay)
        }
        return
      }
      const id = info.mtimeMs+':'+stat.birthtimeMs
      if (battle && battle.id!==id) reset()
      const damage = true
      if (battle && (battle.size===stat.size || Date.now()-lastRead<5000)) return
      const epoch=generation
      lastRead=Date.now()
      const next=await snapshot(folder,archive,damage)
      if (closed||epoch!==generation||fs.statSync(head).mtimeMs!==info.mtimeMs) return
      const complete=next.players.every(p=>p.account||p.bot)
      if (!battle) {
        battle={...next,id,started:info.mtimeMs,region:next.region||settings.region,detected:next.region,tried:new Set()}
        if (next.region) {settings.region=next.region;save()}
        lookup()
      } else {
        const changed=battle.players.some((p,i)=>p.account!==next.players[i]?.account)
        for (const p of battle.players) Object.assign(p,next.players[p.index])
        if (!battle.manual && next.region && next.region!==battle.region) {
          battle.region=next.region
          battle.detected=next.region
          settings.region=next.region
          save()
          lookup()
        } else if (changed) lookup()
      }
      battle.size=next.size
      battle.complete=complete
      battle.updated=Date.now()
      status=complete?'对局中':'正在识别玩家'
    } catch (err) {
      status=err.message.includes('Command failed')?'等待下一批完整数据':err.message.slice(0,100)
    } finally {
      busy=false
      emit()
      if (closed) fs.rmSync(scratch,{recursive:true,force:true})
    }
  }
  function replayStats(region, roster, publish) {
    replayClient.stop()
    if (!regions.includes(region) || !Array.isArray(roster) || roster.length>128) return
    const players = roster.filter(p=>Number.isSafeInteger(p.account) && p.account>0 &&
      Number.isSafeInteger(p.shipId) && p.shipId>0).map(({account,shipId})=>({account,shipId}))
    if (!players.length) return
    const match = {region,players}
    const send = () => publish(players,match.network)
    return replayClient.query(match,{url,columns:[],ranks:false},send)
  }
  const timer=setInterval(scan,1500)
  scan()
  return {state,configure,replayStats,clean:db.clean,close(){
    closed=true
    clearInterval(timer)
    client.stop()
    replayClient.stop()
    db.close()
    if (!busy) fs.rmSync(scratch,{recursive:true,force:true})
  }}
}
module.exports={createLive,endpoint}
