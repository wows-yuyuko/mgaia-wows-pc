// Only local replay observations feed these bars, including bots and private accounts.
function shipHealth(player) {
  const {hp,maxHp,hpState}=player
  if (!Number.isFinite(maxHp) || maxHp<=0) return null
  if (hpState==='sunk') return {hp:0,maxHp,state:'sunk'}
  if (hpState==='initial') return {hp:maxHp,maxHp,state:'initial'}
  if (!Number.isFinite(hp) || hp<0) return null
  return {hp:Math.min(hp,maxHp),maxHp,state:hpState}
}

function teamHealth(players) {
  const pool={hp:0,maxHp:0,initial:0,last:0,missing:0}
  for (const p of players) {
    const value=shipHealth(p)
    if (!value) { pool.missing++; continue }
    pool.hp+=value.hp
    pool.maxHp+=value.maxHp
    if (value.state==='initial') pool.initial++
    if (value.state==='last') pool.last++
  }
  return pool
}

function paintHealth(el,value) {
  const ratio=value?.maxHp ? value.hp/value.maxHp : null
  if (ratio===null) {
    el.style.removeProperty('--fill')
    delete el.dataset.hp
    return '—'
  }
  el.style.setProperty('--fill',(ratio*100)+'%')
  el.dataset.hp=''
  if (ratio===0) return '0%'
  if (ratio<0.01) return '<1%'
  return Math.min(ratio===1?100:99,Math.round(ratio*100))+'%'
}

function drawPool(id,players) {
  const bar=$(id+'-pool')
  const total=teamHealth(players)
  const percent=paintHealth(bar,total)
  bar.replaceChildren()
  add(bar,'span',total.missing?'已知血池':'总血池')
  const notes=[]
  if (total.initial) notes.push(total.initial+' 艘按初始值')
  if (total.last) notes.push(total.last+' 艘上次观测')
  if (total.missing) notes.push(total.missing+' 艘未知')
  add(bar,'small',notes.join(' · '))
  if (total.maxHp) add(bar,'span',number(total.hp)+' / '+number(total.maxHp))
  add(bar,'b',(total.initial||total.last?'≈ ':'')+percent)
  bar.title='各舰剩余血量合计 ÷ 血量上限合计。未观测的舰船暂按初始值估算，失去视野后沿用上次观测。'
}
