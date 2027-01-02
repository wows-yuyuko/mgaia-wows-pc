const api = window.wowsDesktop
const $ = id => document.getElementById(id)
const fields = {battle:'场次',win:'胜率',damage:'场均伤害',pr:'PR',observed:'已观测伤害',
  frags:'场均击杀',xp:'场均经验',scoutingDamage:'侦察伤害',planesKilled:'场均击落',today:'今日胜率',week:'近7天胜率'}
const number = (x,k) => {
  if (!Number.isFinite(x)||x<0) return '—'
  if (['win','today','week'].includes(k)) return x.toFixed(2)+'%'
  return x.toLocaleString('zh-CN',{maximumFractionDigits:['planesKilled','frags'].includes(k)?2:0})
}
const stamp = t => new Date(t).toLocaleString('zh-CN',{hour12:false})
function add(parent,tag,value,cls='') {
  const el = document.createElement(tag)
  if (value!=null) el.textContent=value
  el.className=cls
  parent.append(el)
  return el
}
function details(p,match) {
  $('title').textContent=p.name+' · '+match.region.toUpperCase()+' 单舰榜'
  $('rankTime').textContent='榜单同步于 '+stamp(match.rankTime)
  const target=$('ranks')
  target.replaceChildren()
  const table=add(target,'table')
  const head=add(table,'tr')
  for (const title of ['舰船','名次','场次','胜率','场均伤害','PR']) add(head,'th',title)
  for (const r of [...p.ranks].sort((a,b)=>a.rank-b.rank)) {
    const tr=add(table,'tr',null,r.ship===p.shipId?'self':'')
    for (const text of [r.name,'#'+r.rank,number(r.battles),number(r.win,'win'),number(r.damage),number(r.pr)]) add(tr,'td',text)
  }
  $('detail').showModal()
}
const shipClasses = ['AirCarrier','Battleship','Cruiser','Destroyer','Submarine']
// 舰船编号第二位是国家代码。同舰种、同等级按游戏阵营顺序排列。
const nationOrder = ['J','A','R','G','B','F','I','V','W','H','S','U','X','Z']
function nationRank(player) {
  const rank = nationOrder.indexOf(player.shipIndex?.[1])
  return rank < 0 ? nationOrder.length : rank
}
function tabOrder(a,b) {
  const classOrder = p => shipClasses.indexOf(p.shipType) < 0 ? shipClasses.length : shipClasses.indexOf(p.shipType)
  return classOrder(a)-classOrder(b) || Number(b.tier||0)-Number(a.tier||0) ||
    nationRank(a)-nationRank(b) || (a.shipIndex||'').localeCompare(b.shipIndex||'') || a.index-b.index
}

function drawTeam(id,players,match,cols) {
  const target=$(id)
  const scroll=target.parentElement.scrollLeft
  const table=document.createElement('table')
  const head=add(table,'tr')
  for (const text of ['玩家 / 舰船','统计',...cols.map(k=>k==='observed'&&match.finished&&players.some(p=>p.final!=null)?'本局伤害':fields[k])]) add(head,'th',text)
  for (const p of [...players].sort(tabOrder)) {
    const stats=p.stats||{}
    for (const kind of ['summary','ship']) {
      const top=kind==='summary'
      const row=add(table,'tr',null,(top?'first':'second')+(p.relation===0?' self':''))
      if (top) {
        const name=add(row,'td')
        name.rowSpan=2
        const playerName=add(name,'span',(p.relation===0?'★ ':'')+p.name,'name')
        playerName.title=p.name
        if (!stats.hidden && stats.summary?.prColor) playerName.style.color=stats.summary.prColor
        add(name,'span',p.shipName,'ship').title=p.shipName
        if (p.ranks?.length && !stats.hidden) {
          const current=p.ranks.find(r=>r.ship===p.shipId)
          const other=p.ranks.length-Number(!!current)
          const rank=current?'🏆 第 '+current.rank+' 名'+(other?' · 另有 '+other+' 艘':''):other+' 艘上榜'
          add(name,'button',rank,'rank').onclick=()=>details(p,match)
        }
      }
      if (stats.hidden && !top) continue
      const time=top?stats.summaryTime:stats.shipsTime
      const stale=time && Date.now()-time>=21600000
      const label=add(row,'td',top?'总览':'单舰',stale?'mode old':'mode')
      if (time) label.title='更新于 '+stamp(time)
      if (stale) add(label,'div',new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))
      const reason=p.bot?'电脑':!p.account?'待识别':!match.region?'待选区服':
        !stats[kind]?(time?'暂无记录':p.lookup?.[kind]||'暂无数据'):''
      const metrics=cols.filter(k=>k!=='observed')
      if (stats.hidden) {
        label.textContent = '隐藏战绩'
        label.rowSpan = 2
        label.colSpan = metrics.length + 1
      } else if (reason && metrics.length) add(row,'td',reason,'mode').colSpan=metrics.length
      else for (const k of metrics) {
        const info=stats[kind]
        const metric=add(row,'td',k==='pr' && info?.prNote ? info.prNote : number(info?.[k],k))
        if (match.region==='eu' && ['today','week'].includes(k)) metric.title='欧服公开档案仅提供累计随机战数据'
        if (k==='pr' && info?.excluded) metric.title='有 '+info.excluded+' 场缺少基准，未计入 PR'
        if (k==='pr' && stats[kind]?.prColor) metric.style.color=stats[kind].prColor
      }
      if (top&&cols.includes('observed')) {
        const cell=add(row,'td',number(p.final??p.damage))
        cell.rowSpan=2
        cell.title=p.final!=null?'结算伤害':'本机已记录的事件，可能漏记视野外伤害'
        if (match.finished) add(cell,'div',p.final!=null?'结算伤害':'已观测','mode')
      }
    }
  }
  target.replaceChildren(table)
  target.parentElement.scrollLeft=scroll
}
function draw({options,status,battle,connected}) {
  $('status').textContent=status
  $('enabled').checked=options.enabled
  $('directory').textContent=options.folder||'尚未选择'
  $('region').value=battle?.region||options.region
  $('network').textContent=battle?.network||(connected?'':'仅本机 · 未配置共享服务')
  for (const el of $('columns').querySelectorAll('input')) el.checked=options.columns.includes(el.value)
  $('empty').hidden=!!battle
  $('match').hidden=!battle
  $('hint').textContent=options.enabled?'检测到游戏名单后将在此展示双方玩家。'+(options.folder||'请选择游戏安装目录。'):'可在显示与设置中开启自动查询。'
  $('empty').querySelector('h2').textContent=options.enabled?'等待进入战斗':'自动查询已关闭'
  if (!battle) return
  const a=battle.players.filter(p=>p.relation!==2)
  const b=battle.players.filter(p=>p.relation===2)
  $('ours').textContent=a.length+' 人'
  $('theirs').textContent=b.length+' 人'
  $('meta').textContent=[battle.map,'随机战统计',battle.detected===battle.region?'自动识别区服':battle.region?'当前所选区服':'请选择区服',
    battle.rankTime?'榜单同步 '+stamp(battle.rankTime):'',battle.rankWarning,battle.updated?'采样 '+new Date(battle.updated).toLocaleTimeString():''].filter(Boolean).join('  ·  ')
  drawTeam('allies',a,battle,options.columns)
  drawTeam('enemies',b,battle,options.columns)
  $('foot').textContent='每人上行为账号总览，下行为本局舰船。金色时间表示缓存已过期。'+(options.columns.includes('observed')?' 已观测伤害可能漏记，赛后按结算战报更新。':'')
}
const error=err=>{ $('notice').textContent=err.message }
for (const [k,title] of Object.entries(fields)) {
  const label=add($('columns'),'label')
  const box=add(label,'input')
  box.type='checkbox'
  box.value=k
  label.append(' '+title)
}
$('settings').onclick=()=>{$('options').hidden=!$('options').hidden}
$('columns').onchange=()=>api.liveSettings({columns:Array.from($('columns').querySelectorAll(':checked'),b=>b.value)}).then(draw).catch(error)
$('enabled').onchange=()=>api.liveSettings({enabled:$('enabled').checked}).then(draw).catch(error)
$('region').onchange=()=>api.liveSettings({region:$('region').value}).then(draw).catch(error)
$('choose').onclick=$('folder').onclick=()=>api.liveFolder().then(draw).catch(err=>{$('options').hidden=false;error(err)})
$('clean').onclick=()=>api.liveClean().then(n=>{$('notice').textContent='已清理 '+n+' 条战绩记录'}).catch(error)
$('close').onclick=()=>$('detail').close()
api.onHostLayout(({theme})=>document.documentElement.classList.toggle('dark',theme==='dark'))
api.requestHostLayout()
api.onLive(draw)
api.liveState().then(draw).catch(error)
