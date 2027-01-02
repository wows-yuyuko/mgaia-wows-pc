const api = window.wowsDesktop
const $ = id => document.getElementById(id)
const fields = {battle:'场次',win:'胜率',damage:'场均伤害',pr:'PR',observed:'已观测伤害',
  frags:'场均击杀',xp:'场均经验',scoutingDamage:'侦察伤害',planesKilled:'场均击落'}
const number = (x,k) => {
  if (!Number.isFinite(x)||x<0) return '—'
  if (k==='win') return x.toFixed(2)+'%'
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

function drawTeam(id,players,match,cols,markers,opponent) {
  const {badges,caption,averages}=markers
  const overview=$(id==='allies'?'ours':'theirs')
  overview.textContent=caption
  overview.title=caption
  const totals=$(id+'-averages')
  totals.replaceChildren()
  for (const [kind,title] of [['win','平均胜率'],['pr','平均 PR']]) {
    const item=add(totals,'span',title+' ')
    const value=add(item,'b',averages[kind])
    // Compare at display precision so identical scores stay neutral.
    if (averages[kind+'Count'] && opponent[kind+'Count']) {
      const gap=parseFloat(averages[kind])-parseFloat(opponent[kind])
      if (gap) value.className=gap>0?'higher':'lower'
    }
    add(item,'small',averages[kind+'Count']+'人')
    item.title='公开随机战总览，每人等权，排除隐藏、电脑和该项缺失的玩家'
  }
  drawPool(id,players)
  const target=$(id)
  const scroll=target.parentElement.scrollLeft
  const table=document.createElement('table')
  const head=add(table,'tr')
  for (const text of ['玩家 / 舰船',...cols.map(k=>k==='observed'&&match.finished&&players.some(p=>p.final!=null)?'本局伤害':fields[k])]) add(head,'th',text)
  const metrics=cols.filter(k=>k!=='observed')
  for (const p of [...players].sort(tabOrder)) {
    const stats=p.stats||{}
    const group=add(table,'tbody',null,p.relation===0?'self':'')
    const health=shipHealth(p)
    const percent=paintHealth(group,health)
    if (health?.state==='initial') group.classList.add('unseen')
    for (const kind of ['summary','ship']) {
      const top=kind==='summary'
      const row=add(group,'tr',null,top?'first':'second')
      if (top) {
        const name=add(row,'td')
        name.rowSpan=2
        const playerName=add(name,'span',(p.relation===0?'★ ':'')+p.name,'name')
        playerName.title=p.name
        if (!stats.hidden && stats.summary?.prColor) playerName.style.color=stats.summary.prColor
        const shipLine=add(name,'div',null,'ship-line')
        add(shipLine,'span',p.shipName,'ship').title=p.shipName
        const state=health?.state
        const text=state==='sunk'?'已沉':state==='initial'?'未观测':(state==='last'||(match.ended&&health))?'≈'+percent:percent
        const hp=add(shipLine,'span',text,'hp-value')
        hp.title=!health?'缺少血量数据':state==='initial'?'未观测，初始血量 '+number(health.maxHp):
          (state==='sunk'?'已击沉':state==='last'||match.ended?'最后观测':'已观测')+' · '+number(health.hp)+' / '+number(health.maxHp)
        const tags=badges.get(p)
        if (tags.length) {
          const strip=add(name,'div',null,'markers')
          for (const tag of tags) add(strip,'span',tag.label,tag.tone).title=tag.title
        }
        if (p.ranks?.length && !stats.hidden) {
          const current=p.ranks.find(r=>r.ship===p.shipId)
          const other=p.ranks.length-Number(!!current)
          const rank=current?'🏆 第 '+current.rank+' 名'+(other?' · 另有 '+other+' 艘':''):other+' 艘上榜'
          add(name,'button',rank,'rank').onclick=()=>details(p,match)
        }
      }
      const time=top?stats.summaryTime:stats.shipsTime
      const stale=time && Date.now()-time>=21600000
      if (time) row.title=(top?'总览':'单舰')+'更新于 '+stamp(time)
      const reason=p.bot?'电脑':!p.account?'待识别':!match.region?'待选区服':
        !stats[kind]?(p.lookup?.[kind]||(time?'暂无记录':'暂无数据')):''
      if (stats.hidden) {
        if (metrics.length) add(row,'td','隐藏战绩','mode').colSpan=metrics.length
        else if (top) add(row.cells[0],'span','隐藏战绩','mode')
      } else if (reason && metrics.length) add(row,'td',reason,'mode').colSpan=metrics.length
      else for (const k of metrics) {
        const info=stats[kind]
        const note=k==='pr' && info?.prNote
        const metric=add(row,'td',note || number(info?.[k],k),note?'mode':'')
        if (stale && k===metrics[0]) metric.classList.add('old')
        if (k==='pr' && info?.excluded) metric.title='有 '+info.excluded+' 场缺少基准，未计入 PR'
        if (k==='pr' && stats[kind]?.prColor) metric.style.color=stats[kind].prColor
      }
      if (top&&cols.includes('observed')) {
        const cell=add(row,'td',number(p.final??p.damage))
        cell.rowSpan=2
        cell.title=p.final!=null?'结算伤害':'本机已记录的事件，可能漏记视野外伤害'
      }
    }
  }
  target.replaceChildren(table)
  target.parentElement.scrollLeft=scroll
  return table
}

// Both tables are new on each draw. Measure before writing so rows can shrink again.
function alignTeams(left,right) {
  const rows = Array.from(left.rows).slice(0,right.rows.length)
  const heights = rows.map((row,i)=>Math.max(row.offsetHeight,right.rows[i].offsetHeight))
  // Hidden records span both rows. Their empty second row can take the entire height.
  // Compare the pair as a unit instead of adding that height to the opposite summary.
  for (let i=1;i+1<rows.length;i+=2) {
    const a=left.rows[i+1], b=right.rows[i+1]
    if (a.cells.length && b.cells.length) continue
    const total=Math.max(left.rows[i].offsetHeight+a.offsetHeight,right.rows[i].offsetHeight+b.offsetHeight)
    heights[i]=Math.ceil(total/2)
    heights[i+1]=total-heights[i]
  }
  rows.forEach((row,i)=>{
    row.style.height = right.rows[i].style.height = heights[i]+'px'
  })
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
  $('meta').textContent=[battle.map,'随机战统计',battle.detected===battle.region?'自动识别区服':battle.region?'当前所选区服':'请选择区服',
    battle.rankTime?'榜单同步 '+stamp(battle.rankTime):'',battle.rankWarning,battle.updated?'采样 '+new Date(battle.updated).toLocaleTimeString():''].filter(Boolean).join('  ·  ')
  const ours=teamMarkers(a), theirs=teamMarkers(b)
  const allies = drawTeam('allies',a,battle,options.columns,ours,theirs.averages)
  const enemies = drawTeam('enemies',b,battle,options.columns,theirs,ours.averages)
  alignTeams(allies,enemies)
  $('foot').textContent='背景条为本机观测的剩余血量，≈ 表示含上次观测或初始估算。同侧同字母为开局分队。总览满 100 场标注大佬（PR ≥ 2100）或偏弱（PR < 750），单舰满 30 场且 PR ≥ 2100 标注单舰强。每人上行为账号总览，下行为本局舰船。金色点线表示缓存已过期，悬停查看更新时间。'+(options.columns.includes('observed')?' 已观测伤害可能漏记，赛后按结算战报更新。':'')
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
