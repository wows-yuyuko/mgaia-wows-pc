// Run a single process behind HTTPS. Node 22.13+ includes node:sqlite.
const { DatabaseSync } = require('node:sqlite')
const { service } = require('./service')
const paths = {
  summary:'/public/wows/account/user/info2', ships:'/public/wows/account/ship/info/list',
  today:'/public/wows/account/day/info', week:'/public/wows/account/day/list/info',
  catalog:'/public/wows/encyclopedia/ship/search', rank:'/public/rank/yuyuko_ship'
}
async function upstream(kind, args) {
  const {server,...rest} = args
  const endpoint = kind==='rank' ? paths.rank+'/'+server : paths[kind]
  const params = new URLSearchParams(kind==='rank'?rest:args)
  const response = await fetch(process.env.WOWS_API.replace(/\/$/,'')+endpoint+'?'+params,{
    signal:AbortSignal.timeout(12000),redirect:'error',
    headers: process.env.WOWS_AUTH ? {Authorization:process.env.WOWS_AUTH} : {}
  })
  if (!response.ok) throw new Error('HTTP '+response.status)
  const result = await response.json()
  if (result.code!==200) throw new Error('上游接口 '+result.code)
  return result.data
}
function initDb(file) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY,stamp INTEGER,body BLOB); CREATE INDEX IF NOT EXISTS age ON cache(stamp)')
  return db
}
function maintain(db,date) {
  const month = date.getFullYear()*12+date.getMonth()
  const last = db.prepare("SELECT stamp FROM cache WHERE k='maintenance'").get()
  if (!last||month-last.stamp>=3) {
    const cutoff = new Date(date.getFullYear(),date.getMonth()-3,1)
    cutoff.setDate(Math.min(date.getDate(),new Date(date.getFullYear(),date.getMonth()-2,0).getDate()))
    db.prepare("DELETE FROM cache WHERE (k LIKE 'stat:%' OR k LIKE 'draft:%') AND stamp<?").run(+cutoff)
    db.prepare("INSERT OR REPLACE INTO cache VALUES('maintenance',?,'{}')").run(month)
  }
}
if (require.main===module) {
  if (!process.env.WOWS_API) throw new Error('请指定 WOWS_API 主服务器地址')
  const db = initDb(process.env.CACHE_DB||'shared.sqlite')
  const {server,sync} = service(db,upstream)
  let lastDay, busy=false
  function tick() {
    const now = new Date()
    maintain(db,now)
    if (busy||lastDay===now.toDateString()||now.getHours()!==Number(process.env.RANK_HOUR||23)) return
    lastDay=now.toDateString()
    busy=true
    sync().catch(console.error).finally(()=>{busy=false})
  }
  server.listen(Number(process.env.PORT||8787),process.env.HOST||'127.0.0.1')
  setInterval(tick,60000)
  tick()
}
module.exports = {initDb,maintain,upstream}
