// Run a single process behind HTTPS. Node 22.13+ includes node:sqlite.
const { DatabaseSync } = require('node:sqlite')
const { service } = require('./service')
const paths = {
  baseline:'/public/wows/encyclopedia/ship/server/data',
  colors:'/public/wows/encyclopedia/pr/list',
  summary:'/public/wows/account/user/info2', ships:'/public/wows/account/ship/info/list',
  today:'/public/wows/account/day/info', week:'/public/wows/account/day/list/info',
  catalog:'/public/wows/encyclopedia/ship/search', rank:'/public/rank/yuyuko_ship'
}
async function upstream(kind, args) {
  if (args.server==='eu') {
    if (kind==='profile') return require('./vortex').profile(args.accountId)
    if (!process.env.WG_APPLICATION_ID && ['summary','ships'].includes(kind))
      throw new Error('未配置欧服备用应用 ID')
    if (kind==='summary' || kind==='ships') return require('./wg').euStats(kind,args.accountId)
    if (kind==='today' || kind==='week') throw new Error('欧服官方战绩暂缺历史快照')
  }
  const {server,...rest} = args
  const endpoint = kind==='rank' ? paths.rank+'/'+server : paths[kind]
  const params = new URLSearchParams(kind==='rank'?rest:args)
  const response = await fetch(process.env.WOWS_API.replace(/\/$/,'')+endpoint+'?'+params,{
    signal:AbortSignal.timeout(3 * 60 * 1000),redirect:'error',
    headers: process.env.WOWS_AUTH ? {Authorization:process.env.WOWS_AUTH} : {}
  })
  if (!response.ok) throw new Error('HTTP '+response.status)
  const result = await response.json()
  // 541 是账号隐私状态，只有玩家战绩接口使用这个语义。
  if (Number(result.code) === 541 && ['summary','ships','today','week'].includes(kind)) {
    return { userInfo: { accountId:args.accountId, isHidden:true } }
  }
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
  const envFile = require('node:path').join(__dirname, '.env')
  if (require('node:fs').existsSync(envFile)) process.loadEnvFile(envFile)
  if (!process.env.WOWS_API) throw new Error('请指定 WOWS_API 主服务器地址')
  const db = initDb(process.env.CACHE_DB||'shared.sqlite')
  const {server,sync} = service(db,upstream)
  const {refreshReference} = require('./reference')
  async function refreshTables() {
    try { await refreshReference(db,upstream) }
    catch (err) { console.warn('亚服 PR 基准同步失败，保留上次版本',err.message) }
  }
  let refreshing=false
  function refresh() {
    if (refreshing) return
    refreshing=true
    refreshTables().finally(()=>{refreshing=false})
  }
  refresh()
  setInterval(refresh,6*3600000)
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
