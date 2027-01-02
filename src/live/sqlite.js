const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { root } = require('../replay/runtime')

// One serialized connection. Only complete snapshots cross the transaction boundary.
function openCache(directory) {
  let child
  const pending = []
  const watchers = new Set()
  function start() {
    const db = spawn(join(root, 'vendor', 'sqlite', 'Cache.exe'), [join(directory, 'live.sqlite')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    })
    child = db
    function stopped(error) {
      if (child !== db) return
      child = null
      for (const request of pending.splice(0)) request.reject(error)
      db.kill()
    }
    db.on('error', stopped)
    db.stdin.on('error', stopped)
    db.on('close', () => stopped(new Error('本机 SQLite 已断开')))
    createInterface({ input: db.stdout }).on('line', line => {
      if (db !== child) return
      const request = pending.shift()
      if (!request) return
      try {
        const rows = JSON.parse(line)
        if (rows.error) throw new Error(rows.error)
        request.resolve(rows)
      } catch (err) { request.reject(err) }
    })
  }
  function query(batch) {
    return new Promise((resolve, reject) => {
      if (!child) start()
      pending.push({ resolve, reject })
      child.stdin.write(JSON.stringify(batch) + '\n')
    })
  }
  return {
    read: keys => query(Object.fromEntries(keys.map(key => [key, null]))),
    onRecords(fn,signal) {
      watchers.add(fn)
      signal.addEventListener('abort',()=>watchers.delete(fn),{once:true})
    },
    async write(rows) {
      await query(Object.fromEntries(rows.map(row => [row.key, row.at + ':' + JSON.stringify(row)])))
      // Replay and live queries share this database but have separate in-memory views.
      const records=rows.filter(row=>row.key.startsWith('stat:'))
      if (records.length) for (const notify of watchers) notify(records)
    },
    clean: () => {
      const date = new Date()
      const day = date.getDate()
      date.setDate(1)
      date.setMonth(date.getMonth() - 1)
      date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth()+1, 0).getDate()))
      return query({ clean: String(date.getTime()) }).then(rows => rows[0])
    },
    close: () => child?.stdin.end()
  }
}
module.exports = { openCache }
