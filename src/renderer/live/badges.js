// Use the original roster order, even when the user changes the display order.
function teamMarkers(players) {
  const groups = new Map()
  const badges = new Map()
  let rated = 0, experts = 0
  let wins = 0, winCount = 0, points = 0, prCount = 0
  for (const p of players) {
    const tags = []
    badges.set(p,tags)
    if (p.bot) continue
    if (/^[1-9]\d*$/.test(p.division)) {
      if (!groups.has(p.division)) groups.set(p.division,[])
      groups.get(p.division).push(p)
    }
    const {summary,ship,hidden} = p.stats || {}
    if (hidden) continue
    // Each public player counts once. Only badges require 100 battles.
    if (summary?.battle > 0) {
      if (Number.isFinite(summary.win) && summary.win>=0 && summary.win<=100) {
        wins+=summary.win
        winCount++
      }
      if (Number.isFinite(summary.pr) && summary.pr>=0) {
        points+=summary.pr
        prCount++
      }
    }
    if (summary?.battle >= 100 && Number.isFinite(summary.pr)) {
      rated++
      if (summary.pr >= 2100) {
        experts++
        tags.push({label:'大佬',tone:'expert',title:'账号总览 PR ≥ 2100，至少 100 场'})
      } else if (summary.pr < 750) {
        tags.push({label:'偏弱',tone:'low',title:'账号总览 PR < 750，至少 100 场'})
      }
    }
    if (ship?.battle >= 30 && ship.pr >= 2100 && Number.isFinite(ship.pr))
      tags.push({label:'单舰强',tone:'specialist',title:'本舰 PR ≥ 2100，至少 30 场'})
  }
  let divisions = 0
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const label = '队' + String.fromCharCode(65+divisions++)
    for (const p of group) {
      const peers = group.filter(member=>member!==p).map(member=>member.name)
      badges.get(p).unshift({label,tone:'division',title:'开局分队 · 同队成员：'+peers.join('、')})
    }
  }
  const overview = [players.length+' 人',rated ? '大佬 '+experts+' / 已评 '+rated : '',divisions ? divisions+' 支分队' : '']
  const averages = {
    win:winCount ? (wins/winCount).toFixed(2)+'%' : '—',
    pr:prCount ? String(Math.round(points/prCount)) : '—',
    winCount,prCount
  }
  return {badges,averages,caption:overview.filter(Boolean).join('  ·  ')}
}
