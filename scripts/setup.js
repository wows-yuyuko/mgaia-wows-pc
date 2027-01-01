const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const root = path.resolve(__dirname,'..')
const target = path.join(root,'dist','win-unpacked-live')
const exe = fs.readdirSync(target).find(name=>name.endsWith('.exe'))
const name = 'WoWS-Live-Setup.exe'
const output = path.join(root,'dist',name)
if (fs.existsSync(output)) throw new Error('安装包已存在，请先移动旧包')
const stage = fs.mkdtempSync(path.join(root,'dist','setup-'))
const jar = path.join(path.dirname(require('../src/replay/runtime').java),'jar.exe')
const run = (cmd,args)=>execFileSync(cmd,args,{cwd:stage,stdio:'inherit',env:{...process.env,TMP:stage,TEMP:stage}})
const framework = path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319')
const refs = ['mscorlib','System','System.Core','System.Windows.Forms','System.IO.Compression',
  'System.IO.Compression.FileSystem','Microsoft.CSharp','System.Web.Extensions'].map(n=>'/r:'+path.join(framework,n+'.dll'))
const source = fs.readFileSync(path.join(__dirname,'Install.cs'),'utf8').replace('APP_EXE',exe)
fs.writeFileSync(path.join(stage,'Install.cs'),'\ufeff'+source)
try {
  run(jar,['--create','--no-manifest','--file','desktop.zip','-C',target,'.'])
  const args = ['/nologo','/platform:x64','/target:winexe','/out:'+name,'/resource:desktop.zip,desktop.zip',...refs,'Install.cs']
  if (process.env.ROSLYN_CSC) run('dotnet',[process.env.ROSLYN_CSC,'/nostdlib',...args])
  else run(path.join(framework,'csc.exe'),args)
  const check = path.join(stage,'check')
  run(path.join(stage,name),['--verify',check])
  const installed = path.join(check,fs.readdirSync(check)[0])
  const helper = path.join(installed,'resources','app','vendor','sqlite','Cache.exe')
  const result = execFileSync(helper,[path.join(stage,'verify.sqlite')],{
    input:'{"test":"1:123"}\n{"test":null}\n',encoding:'utf8'})
  if (!result.includes('[123]')) throw new Error('安装后数据库校验失败')
  fs.renameSync(path.join(stage,name),output)
  console.log('安装内容和独立 SQLite 验证通过',output)
} finally {
  fs.rmSync(stage,{recursive:true,force:true,maxRetries:4})
}
