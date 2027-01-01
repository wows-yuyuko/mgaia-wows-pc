// 使用战后交战结算计算评级，避免把视野不完整的逐帧伤害当作最终数据。
const baseByTier = [0, 1000, 1315, 1729, 2274, 2990, 3932, 5171, 6800, 8941, 11758, 15462]
const weights = {
  Submarine: [0.25, 0.10, 0.25, 0.10],
  Destroyer: [0.23, 0.09, 0.23, 0.09],
  Cruiser: [0.23, 0.33, 0.16, 0.15],
  Battleship: [0.19, 0.28, 0.19, 0.24],
  AirCarrier: [0.28, 0.38, 0.21, 0.05]
}

function scoreBattle(players, duration, winner) {
  const byId = new Map(players.map(p => [String(p.account_id), p]))
  const received = new Map()
  for (const p of players) {
    for (const hit of p.stats.targets) {
      const target = byId.get(hit.id)
      if (target && target !== p) received.set(target, (received.get(target) || 0) + hit.damage)
    }
  }
  const base = p => baseByTier[Number(p.tier)] || 1000
  const remaining = p => {
    if (!p.alive) return 0
    const fraction = Math.max(0, 1 - (received.get(p) || 0) / (p.maxHealth || 1))
    return base(p) * (0.25 + 0.75 * fraction)
  }
  const winners = players.filter(p => p.team_id === winner)
  const victoryPool = winners.reduce((total, p) => total + remaining(p), 0)
  const winnerBase = winners.reduce((total, p) => total + base(p), 0)
  const damageBonus = players.reduce((amount, p) => amount + p.damage, 0) * 0.005
  const perMinute = duration > 0 ? 60 / duration : 0
  const small = p => ['Submarine', 'Destroyer'].includes(p.shipType)
  const metrics = new Map()
  for (const p of players) {
    let contribution = 0
    for (const hit of p.stats.targets) {
      const target = byId.get(hit.id)
      if (!target || target.team_id === p.team_id || !received.get(target)) continue
      contribution += (base(target) - remaining(target)) * hit.damage / received.get(target)
    }
    const victory = p.team_id === winner && winnerBase ? Math.round(victoryPool * base(p) / winnerBase) : 0
    p.stats.power = Math.round(contribution) + victory
    p.stats.victoryBonus = victory
    const taken = p.stats.received.reduce((sum, item) => sum + item.value, 0)
    const cost = taken + 1500 * p.stats.planesLost
    metrics.set(p, [(p.damage + damageBonus) / (cost || 1), p.damage * perMinute,
      p.stats.spotting * perMinute, taken ? p.stats.potential / taken : null])
  }
  for (const group of [true, false]) {
    const peers = players.filter(p => small(p) === group && p.shipType !== 'AirCarrier')
    const means = [2, 60000, 50000, 3].map((fallback, i) => {
      const valid = peers.filter(p => metrics.get(p)[3] !== null || i === 1 || i === 2)
      return valid.reduce((sum, p) => sum + metrics.get(p)[i], 0) / valid.length || fallback
    })
    for (const p of players.filter(p => small(p) === group)) {
      const factors = weights[p.shipType] || weights.Cruiser
      const parts = metrics.get(p).map((v, i) => (v ?? means[i]) / means[i] * factors[i] * 100)
      p.stats.efficiency = Math.round(p.stats.power + p.stats.planesKilled + parts.reduce((a, b) => a + b, 0))
      p.stats.contributions = parts.map(Math.round)
    }
  }
}

module.exports = { scoreBattle }
