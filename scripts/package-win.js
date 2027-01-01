const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const dist = path.join(root, 'dist')
const output = path.join(dist, process.argv.includes('--live') ? 'win-unpacked-live' : 'win-unpacked')
const electron = path.join(root, 'node_modules', 'electron', 'dist')
const javaHome = process.env.JAVA_HOME || path.dirname(path.dirname(require('../src/replay/runtime').java))
const jlink = path.join(javaHome, 'bin', 'jlink.exe')

if (process.platform !== 'win32' || !fs.existsSync(jlink)) {
  throw new Error('请在 Windows 上将 JAVA_HOME 指向 JDK 25')
}
if (fs.existsSync(output)) throw new Error('请先移走已有的 dist/win-unpacked，再重新打包')

fs.mkdirSync(dist, { recursive: true })
const stage = fs.mkdtempSync(path.join(dist, 'desktop-'))
const app = path.join(stage, 'resources', 'app')
const copy = (file) => fs.cpSync(path.join(root, file), path.join(app, file), { recursive: true })

fs.cpSync(electron, stage, { recursive: true })
fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'mgaia-wows-pc.exe'))
fs.unlinkSync(path.join(stage, 'resources', 'default_app.asar'))
for (const file of ['package.json', 'src', 'resources', 'vendor/parser', 'vendor/sqlite']) copy(file)

if (fs.existsSync(path.join(root,'live-service.json'))) copy('live-service.json')
const parserDir = path.join(app, 'vendor', 'parser')
const parserJar = path.join(parserDir, path.basename(require('../src/replay/runtime').jar))
const replayDir = path.join(app, 'src', 'replay')
execFileSync(path.join(javaHome, 'bin', 'javac.exe'), [
  '-encoding', 'UTF-8', '-proc:none', '-cp', parserJar, '-d', replayDir, path.join(replayDir, 'LocalMerge.java'), path.join(replayDir, 'LiveReader.java')
], { stdio: 'inherit' })

execFileSync(jlink, [
  '--add-modules', 'java.base,java.desktop,java.sql,jdk.charsets,jdk.localedata',
  '--no-header-files', '--no-man-pages',
  '--output', path.join(app, 'vendor', 'runtime')
], { stdio: 'inherit' })

const { analyzeReplay, SAMPLE } = require(path.join(app, 'src/replay/replay-analyze'))
async function verify() {
  // 构建自检使用独立临时目录，避免依赖构建机的系统临时路径。
  const scratch = fs.mkdtempSync(path.join(dist, 'check-'))
  process.env.TEMP = scratch
  process.env.TMP = scratch
  const helper = path.join(app,'vendor','sqlite','Cache.exe')
  const sqlite = execFileSync(helper,[path.join(scratch,'probe.sqlite')],{
    encoding:'utf8', input:'{"probe":"1:123"}\n{"probe":null}\n'
  })
  if (!sqlite.includes('[123]')) throw new Error('SQLite 读写验证失败')
  const result = await analyzeReplay(SAMPLE)
  await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  if (!result.ok || !result.players.length || !result.minimap.frames.length || !result.mapImage) {
    throw new Error('离线样例验证失败')
  }
  fs.renameSync(stage, output)
  console.log('本地回放验证通过', output, result.players.length, result.minimap.frames.length)
}

verify().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
