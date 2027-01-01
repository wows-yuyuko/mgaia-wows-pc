// All modes and background jobs share a single sliding window.
function queue() {
  const waiting = new Map()
  const starts = []
  let active = 0
  let timer
  function pump() {
    clearTimeout(timer)
    while (active < 8 && waiting.size) {
      const now = Date.now()
      while (starts.length && starts[0] <= now - 1000) starts.shift()
      if (starts.length >= 4) {
        timer = setTimeout(pump, starts[0] + 1001 - now)
        return
      }
      let next
      for (const job of waiting.values()) {
        if (!next || job.priority < next.priority) next = job
        if (next.priority === 0) break
      }
      waiting.delete(next.id)
      if (next.obsolete()) {
        next.reject(new Error('已换局'))
        continue
      }
      starts.push(now)
      active++
      Promise.resolve().then(next.run).then(next.resolve,next.reject).finally(() => {
        active--
        pump()
      })
    }
  }
  return (id, priority, run, obsolete = () => false) => new Promise((resolve,reject) => {
    waiting.set(id,{id,priority,run,resolve,reject,obsolete})
    pump()
  })
}
module.exports = {queue}
